export const isRequestSettledError = (error: Error): boolean =>
  "tag" in error && (
    error.tag === "FormNotFoundError"
    || error.tag === "FormAlreadySettledError"
    || error.tag === "PermissionNotFoundError"
  )
