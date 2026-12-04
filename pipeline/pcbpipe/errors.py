class PipelineError(Exception):
    """An error with a stable machine-readable code (the CLI prints it as JSON on stderr)."""

    def __init__(self, code: str, message: str = ""):
        super().__init__(f"{code}: {message}" if message else code)
        self.code = code
        self.message = message or code
