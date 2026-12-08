export class ProviderError extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.name = "ProviderError";
    this.code = code;
  }
}
