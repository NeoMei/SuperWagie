#!/usr/bin/env python3
"""Generate one slide image with OpenAI GPT Image (default engine)."""

import argparse
import http.client
import io
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Callable, Optional, Sequence

from PIL import Image

from generation_result import (
    GenerationResult,
    GenerationStatus,
    classify_http_failure,
    safe_message,
)
from image_output import (
    MAX_IMAGE_BYTES,
    PIL_FORMATS,
    ImageOutputError,
    ImageStreamError,
    _load_image_data,
    decode_base64,
    output_format,
    parse_json_response,
    prepare_target,
    prepared_lock_target,
    preflight_output,
    publish_bytes,
    read_bounded_image_stream,
    read_response_body,
    resolve_output_path,
    validate_image_bytes,
    validate_retries,
)
from output_lock import OutputLockError, output_lock
from provider_credentials import APIKeyError, load_api_key, validate_api_key, configured_image_binding, image_endpoint, open_provider_request, ProviderRedirectError
from reference_images import encode_reference_images
from retry_delay import retry_delay

API_URL = "https://api.openai.com/v1/images/generations"
DEFAULT_MODEL = "gpt-image-2.6-sunburst"
DEFAULT_SIZE = "2048x1152"
DEFAULT_QUALITY = "medium"
SECRET_PATH = Path("~/.secrets/openai_api_key").expanduser()
OPENAI_POLICY_CODES = frozenset({
    "content_policy_violation",
    "moderation_blocked",
})
OPENAI_RETRYABLE_CODES = frozenset({
    "billing_hard_limit_reached",
    "insufficient_quota",
    "rate_limit_exceeded",
})


def _load_api_key() -> str:
    return load_api_key("OPENAI_API_KEY", SECRET_PATH)


def _output_format(out_path: str) -> str:
    return output_format(out_path)


def _redact(message: object, key: str) -> str:
    return safe_message(message, (key,))


def _environment_redaction_secrets() -> Sequence[str]:
    """Collect the configured environment key for credential-stage diagnostics."""
    key = os.environ.get("OPENAI_API_KEY")
    return (key,) if isinstance(key, str) and key else ()


def _error_details(error: urllib.error.HTTPError, key: str):
    code = None
    message = None
    try:
        raw_body = read_response_body(error)
        if isinstance(raw_body, bytes):
            raw_body = raw_body.decode("utf-8")
        if not isinstance(raw_body, str):
            raise TypeError("HTTP error body must be text or bytes")
        payload = parse_json_response(raw_body)
        if not isinstance(payload, dict):
            raise TypeError("HTTP error envelope must be an object")
        details = payload.get("error")
        if not isinstance(details, dict):
            raise TypeError("HTTP error details must be an object")
        candidate_code = details.get("code")
        if isinstance(candidate_code, str) and candidate_code:
            code = candidate_code
        candidate_message = details.get("message")
        if isinstance(candidate_message, (str, int, float, bool)) and candidate_message:
            message = candidate_message
    except Exception:
        pass
    return code, _redact(message or error.reason or "request failed", key)


def _error_message(error: urllib.error.HTTPError, key: str) -> str:
    return _error_details(error, key)[1]


def _is_unified_gateway_binding(binding: Optional[dict]) -> bool:
    return bool(
        binding
        and (
            binding.get("protocol") == "aliyun"
            or binding.get("providerId") in ("superwagie", "llmrouter")
            or str(binding.get("model", "")).startswith(("doubao-seedream-", "qwen-image-"))
        )
    )


def _decode_image_response(result: object, *, allow_url_fallback: bool = False) -> bytes:
    if not isinstance(result, dict):
        raise ValueError("response envelope must be an object")
    data = result.get("data")
    if not isinstance(data, list) or not data:
        raise ValueError("response data must be a non-empty list")
    first = data[0]
    if not isinstance(first, dict):
        raise ValueError("response image entry must be an object")
    encoded = first.get("b64_json")
    if isinstance(encoded, str) and encoded:
        return decode_base64(encoded)
    if allow_url_fallback:
        image_url = first.get("url")
        if isinstance(image_url, str) and image_url:
            parsed = urllib.parse.urlsplit(image_url)
            if parsed.scheme != "https" or not parsed.netloc:
                raise ValueError("response image URL must use HTTPS")
            with open_provider_request(urllib.request.Request(image_url), timeout=120) as response:
                return read_bounded_image_stream(response, max_bytes=MAX_IMAGE_BYTES)
    raise ValueError("response b64_json must be a non-empty string")


def _normalize_gateway_format(image: bytes, output_format_value: str) -> bytes:
    loaded = _load_image_data(image, verify=True, copy_image=True)
    expected = PIL_FORMATS[output_format_value]
    if loaded.image_format == expected or loaded.image is None:
        return image
    converted = loaded.image
    if expected == "JPEG" and converted.mode not in ("RGB", "L"):
        converted = converted.convert("RGB")
    buffer = io.BytesIO()
    save_kwargs = {"quality": 95} if expected in ("JPEG", "WEBP") else {}
    converted.save(buffer, format=expected, **save_kwargs)
    return buffer.getvalue()


def _result(
    status: GenerationStatus,
    message: object,
    output_path: Optional[str] = None,
    secrets: Sequence[str] = (),
) -> GenerationResult:
    return GenerationResult(
        status,
        "openai",
        "api",
        output_path=output_path,
        safe_message=safe_message(message, secrets),
    )


def _gen_owned(
    prompt: str,
    target,
    retries: int = 2,
    overwrite: bool = False,
    progress: Optional[Callable[[str], None]] = None,
    reference_images=None,
) -> GenerationResult:
    """Generate while the caller owns a prepared output lock."""
    try:
        output_format_value = _output_format(str(target))
        target = preflight_output(target, overwrite=overwrite)
    except ImageOutputError:
        return _result(GenerationStatus.LOCAL_FAILURE, "unable to prepare output target")

    redaction_secrets = _environment_redaction_secrets()
    try:
        binding = configured_image_binding("openai")
    except APIKeyError as error:
        return _result(GenerationStatus.AUTH_UNAVAILABLE, str(error))
    is_unified_gateway = _is_unified_gateway_binding(binding)
    if reference_images and not is_unified_gateway:
        return _result(
            GenerationStatus.UNAVAILABLE,
            "requested API adapter cannot preserve reference images",
            secrets=redaction_secrets,
        )
    key = binding["apiKey"] if binding else _load_api_key()
    secrets = tuple(redaction_secrets) + ((key,) if isinstance(key, str) and key else ())
    if not key:
        return _result(
            GenerationStatus.AUTH_UNAVAILABLE,
            "OpenAI API key not found. Set OPENAI_API_KEY or create "
            "~/.secrets/openai_api_key",
            secrets=secrets,
        )
    try:
        key = validate_api_key(key)
    except APIKeyError as error:
        return _result(
            GenerationStatus.AUTH_UNAVAILABLE,
            f"OpenAI API key is invalid: {error}",
            secrets=secrets,
        )

    payload = {
        "model": binding["model"] if binding else os.environ.get("OPENAI_IMAGE_MODEL", DEFAULT_MODEL),
        "prompt": prompt,
        "size": os.environ.get("OPENAI_IMAGE_SIZE", DEFAULT_SIZE),
        "quality": os.environ.get("OPENAI_IMAGE_QUALITY", DEFAULT_QUALITY),
        "output_format": output_format_value,
    }
    if is_unified_gateway:
        is_seedream = str(binding["model"]).startswith("doubao-seedream-")
        default_size = "2560x1440" if is_seedream else DEFAULT_SIZE
        payload = {
            "model": binding["model"],
            "prompt": prompt,
            "size": os.environ.get("OPENAI_IMAGE_SIZE", default_size),
            "response_format": "b64_json",
            "n": 1,
        }
        if is_seedream and output_format_value in ("png", "jpeg"):
            payload["output_format"] = output_format_value
        if reference_images:
            payload["image"] = reference_images
    endpoint = image_endpoint(binding, "openai") if binding else API_URL
    body = json.dumps(payload).encode("utf-8")

    for attempt in range(retries + 1):
        request = urllib.request.Request(
            endpoint,
            data=body,
            headers={
                "Authorization": f"Bearer {key}",
                "Content-Type": "application/json",
            },
        )
        try:
            with open_provider_request(request, timeout=180) as response:
                raw_response = read_response_body(response)
        except ProviderRedirectError:
            return _result(GenerationStatus.INVALID_OUTPUT, "provider redirects are not supported")
        except urllib.error.HTTPError as error:
            error_code, remote_message = _error_details(error, key)
            status = classify_http_failure(
                error.code,
                error_code,
                OPENAI_POLICY_CODES,
                OPENAI_RETRYABLE_CODES,
            )
            if status is GenerationStatus.AUTH_UNAVAILABLE:
                message = (
                    "authentication failed; check OPENAI_API_KEY; provider says: "
                    f"{remote_message}"
                )
            else:
                message = remote_message
            should_retry = (
                status is GenerationStatus.RETRYABLE_EXHAUSTED
                and (error.code == 429 or error.code >= 500)
                and attempt < retries
            )
            if should_retry:
                if progress is not None:
                    progress(f"  HTTP {error.code}: {message} (attempt {attempt + 1})")
                time.sleep(retry_delay(attempt, error.headers))
                continue
            return _result(status, message, secrets=secrets)
        except (
            ImageStreamError,
            urllib.error.URLError,
            TimeoutError,
            OSError,
            http.client.HTTPException,
        ) as error:
            message = _redact(error, key)
            if attempt < retries:
                if progress is not None:
                    progress(f"  ERR: {message} (attempt {attempt + 1})")
                time.sleep(retry_delay(attempt))
                continue
            return _result(
                GenerationStatus.RETRYABLE_EXHAUSTED,
                message,
                secrets=secrets,
            )
        except ImageOutputError as error:
            return _result(
                GenerationStatus.INVALID_OUTPUT,
                f"invalid provider response: {_redact(error, key)}",
                secrets=secrets,
            )

        try:
            result = parse_json_response(raw_response)
        except ImageOutputError:
            return _result(
                GenerationStatus.INVALID_OUTPUT,
                "invalid JSON response from OpenAI",
                secrets=secrets,
            )

        try:
            image = _decode_image_response(result, allow_url_fallback=is_unified_gateway)
            if is_unified_gateway:
                image = _normalize_gateway_format(image, output_format_value)
            validate_image_bytes(image, target)
        except ProviderRedirectError:
            return _result(GenerationStatus.INVALID_OUTPUT, "provider redirects are not supported", secrets=secrets)
        except (ImageOutputError, KeyError, IndexError, TypeError, ValueError, OSError) as error:
            return _result(
                GenerationStatus.INVALID_OUTPUT,
                f"invalid image response: {_redact(error, key)}",
                secrets=secrets,
            )
        try:
            byte_count = publish_bytes(image, target, overwrite=overwrite)
        except (ImageOutputError, OSError, TypeError, NotImplementedError) as error:
            return _result(
                GenerationStatus.LOCAL_FAILURE,
                f"output failure: {_redact(error, key)}",
                secrets=secrets,
            )

        return _result(
            GenerationStatus.SUCCESS,
            f"{byte_count // 1024}KB, OpenAI {_redact(payload['model'], key)}",
            str(target.path),
            secrets=secrets,
        )

    return _result(
        GenerationStatus.RETRYABLE_EXHAUSTED,
        "request retries exhausted",
        secrets=secrets,
    )


def _generate_result_with_lock(
    prompt: str,
    out_path: str,
    retries: int,
    overwrite: bool,
    progress: Optional[Callable[[str], None]],
    reference_images=None,
) -> GenerationResult:
    try:
        encoded_references = encode_reference_images(reference_images)
        retries = validate_retries(retries)
        if not isinstance(prompt, str) or not prompt.strip():
            raise ImageOutputError("prompt must be non-empty text")
        if not isinstance(overwrite, bool):
            raise ImageOutputError("overwrite must be a boolean")
        _output_format(out_path)
    except (ImageOutputError, TypeError, ValueError, OSError):
        return _result(GenerationStatus.INVALID_INPUT, "invalid generation arguments")

    try:
        target = prepare_target(resolve_output_path(out_path))
        with output_lock(prepared_lock_target(target)):
            result = _gen_owned(
                prompt,
                target,
                retries,
                overwrite,
                progress,
                **({"reference_images": encoded_references} if encoded_references else {}),
            )
    except (
        ImageOutputError,
        OutputLockError,
        OSError,
        TypeError,
        ValueError,
        NotImplementedError,
    ):
        return _result(GenerationStatus.LOCAL_FAILURE, "unable to prepare output target")

    if not isinstance(result, GenerationResult):
        return _result(
            GenerationStatus.LOCAL_FAILURE,
            "internal generator returned an invalid result",
        )
    return result


def generate_result(
    prompt: str,
    out_path: str,
    retries: int = 2,
    overwrite: bool = False,
    progress: Optional[Callable[[str], None]] = None,
    reference_images=None,
) -> GenerationResult:
    return _generate_result_with_lock(prompt, out_path, retries, overwrite, progress, reference_images)


def gen(
    prompt: str,
    out_path: str,
    retries: int = 2,
    overwrite: bool = False,
) -> bool:
    result = generate_result(
        prompt,
        out_path,
        retries=retries,
        overwrite=overwrite,
        progress=None,
    )
    if result.ok:
        redaction_secrets = _environment_redaction_secrets()
        print(
            f"  OK: {safe_message(result.output_path, redaction_secrets)} "
            f"({safe_message(result.safe_message)})"
        )
    else:
        print(f"  ERR: {safe_message(result.safe_message)}")
    return result.ok


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output_path", help="Output .jpg, .jpeg, .png, or .webp")
    parser.add_argument("prompt", help="Slide image prompt")
    parser.add_argument(
        "--force",
        action="store_true",
        help=(
            "Conditionally perform ownership-preserving replacement; "
            "target may be briefly absent"
        ),
    )
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = _parser().parse_args(argv)
    return 0 if gen(args.prompt, args.output_path, overwrite=args.force) else 1


if __name__ == "__main__":
    raise SystemExit(main())
