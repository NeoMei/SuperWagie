"""Shared loading and validation for provider API keys."""

import os
import json
import subprocess
import base64
import urllib.request
import urllib.error
from pathlib import Path
from typing import Optional, Sequence


class APIKeyError(ValueError):
    """Raised when a configured provider key is unsafe for an HTTP header."""


def is_unified_unihub_mode(environment=None) -> bool:
    """Return True when SuperWagie enforces unified UniHub account-key routing."""
    env = os.environ if environment is None else environment
    if env.get("OPENCHAMBER_UNIHUB_DISABLED") == "1":
        return False
    if str(env.get("OPENCHAMBER_ENTERPRISE_MODE", "")).strip().lower() in ("1", "true", "yes"):
        return False
    mode = env.get("OPENCHAMBER_UNIHUB_MODE")
    if mode in ("device", "on"):
        return True
    if mode == "off":
        return False
    if env.get("SUPERWAGIE_MODEL_RESOLVER"):
        return True
    return env.get("OPENCHAMBER_RUNTIME") == "desktop" or env.get("OPENCHAMBER_ELECTRON_DEV") == "1"


def load_api_key(environment_name: str, secret_path: Path) -> str:
    """Load an environment key first, then a newline-terminated secret file."""
    if is_unified_unihub_mode():
        return ""
    environment_value = os.environ.get(environment_name)
    if environment_value is not None and environment_value != "":
        return environment_value
    try:
        return secret_path.read_text(encoding="utf-8").rstrip("\r\n")
    except (OSError, UnicodeError):
        return ""


def validate_api_key(value: object) -> str:
    """Return a header-safe key without ever including it in an error."""
    if (
        not isinstance(value, str)
        or not value
        or not value.isascii()
        or not value.isprintable()
        or any(character.isspace() for character in value)
    ):
        raise APIKeyError(
            "configured API key is invalid; use non-empty printable ASCII "
            "without whitespace"
        )
    return value


def load_model_binding(purpose: str, supported_protocols: Sequence[str], *, environment=None) -> Optional[dict]:
    """Resolve one configured purpose privately; stdout contains server-only credentials."""
    environment = os.environ if environment is None else environment
    resolver = environment.get("SUPERWAGIE_MODEL_RESOLVER")
    if not resolver:
        data_dir = Path(environment.get("OPENCHAMBER_DATA_DIR", "~/.config/openchamber")).expanduser()
        if (data_dir / "model-configuration.json").exists():
            raise APIKeyError("unified model runtime is unavailable; run this skill from SuperWagie")
        return None
    try:
        result = subprocess.run(
            [environment.get("SUPERWAGIE_MODEL_NODE", "node"), resolver, purpose, *supported_protocols],
            capture_output=True, text=True, timeout=20,
            env={**environment, "ELECTRON_RUN_AS_NODE": "1"}, check=False,
        )
        if result.returncode != 0:
            raise APIKeyError("the selected model binding is unavailable or unsupported; check Model configuration")
        binding = json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        raise APIKeyError("unable to resolve the unified model configuration") from error
    if binding is None:
        return None
    if not isinstance(binding, dict) or binding.get("protocol") not in supported_protocols or not isinstance(binding.get("baseUrl"), str) or not isinstance(binding.get("model"), str):
        raise APIKeyError("invalid unified model configuration response")
    if binding.get("protocol") != "managed-media":
        validate_api_key(binding.get("apiKey"))
    return binding


def generate_managed_image(prompt: str, model: str, size: Optional[str] = None, session_id: Optional[str] = None) -> bytes:
    """Generate one image through the private SuperWagie media broker."""
    resolver = os.environ.get("SUPERWAGIE_MODEL_RESOLVER")
    if not resolver:
        raise APIKeyError("the managed image runtime is unavailable")
    payload = {"prompt": prompt, "expectedModel": model}
    if size:
        payload["size"] = size
    if session_id:
        payload["sessionID"] = session_id
    try:
        result = subprocess.run(
            [os.environ.get("SUPERWAGIE_MODEL_NODE", "node"), resolver, "--generate-image"],
            input=json.dumps(payload), capture_output=True, text=True, timeout=180,
            env={**os.environ, "ELECTRON_RUN_AS_NODE": "1"}, check=False,
        )
        if result.returncode != 0:
            if result.stderr.strip() == "platform_media_recovery_unavailable":
                raise APIKeyError("Managed image generation is temporarily unavailable until interrupted requests can be recovered safely. 托管图片生成暂不可用，待中断恢复能力完成后启用。")
            if result.stderr.strip() == "model_configuration_agent_session_required":
                raise APIKeyError("Run this skill in one active agent session and retry. 请在唯一运行中的主智能体会话里重试。")
            if result.stderr.strip() == "platform_model_scope_restart_required":
                raise APIKeyError("Your account or sign-in has changed. Restart SuperWagie to continue. 账户或登录状态已变化，请重启 SuperWagie 后继续。")
            raise APIKeyError("the managed image runtime failed")
        value = json.loads(result.stdout)
        encoded = value.get("images", [])[0].get("data")
        if not isinstance(encoded, str) or not encoded:
            raise APIKeyError("the managed image runtime returned no image")
        return base64.b64decode(encoded, validate=True)
    except APIKeyError:
        raise
    except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError, IndexError, base64.binascii.Error) as error:
        raise APIKeyError("the managed image runtime returned an invalid image") from error


def configured_image_binding(engine: str) -> Optional[dict]:
    binding = load_model_binding("image-generation", ("openai-compatible", "aliyun", "gemini", "volcengine"))
    if binding is None:
        if is_unified_unihub_mode():
            raise APIKeyError("SuperWagie UniHub image-generation model is not configured; check your UniHub account key")
        return None
    expected = {"openai-compatible": "openai", "aliyun": "openai", "gemini": "gemini", "volcengine": "doubao"}[binding["protocol"]]
    if engine != expected:
        raise APIKeyError("the requested image adapter differs from the selected model; use the configured provider")
    return binding


def image_endpoint(binding: dict, engine: str) -> str:
    base_url = binding["baseUrl"].rstrip("/")
    if binding["protocol"] == "aliyun":
        base_url = base_url.split("/compatible-mode/v1", 1)[0].split("/api/v1", 1)[0] + "/compatible-mode/v1"
    if engine == "gemini":
        from urllib.parse import quote
        return base_url + "/models/" + quote(binding["model"], safe="") + ":generateContent"
    return base_url + "/images/generations"


class ProviderRedirectError(urllib.error.URLError):
    """Authenticated requests must not cross a redirect or forward credentials."""

    def __init__(self):
        super().__init__("provider redirects are not supported")


class _RefuseProviderRedirects(urllib.request.HTTPRedirectHandler):
    def http_error_302(self, request, response, status, message, headers):
        try:
            response.close()
        finally:
            raise ProviderRedirectError()

    http_error_301 = http_error_302
    http_error_303 = http_error_302
    http_error_307 = http_error_302
    http_error_308 = http_error_302


def open_provider_request(request: urllib.request.Request, timeout: int):
    """Open only the configured endpoint; never forward keys through redirects."""
    return urllib.request.build_opener(_RefuseProviderRedirects()).open(request, timeout=timeout)
