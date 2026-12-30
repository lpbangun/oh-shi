export function boardLabel(careersUrl: string) {
  try {
    const url = new URL(careersUrl);
    return `${url.host}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return careersUrl;
  }
}
