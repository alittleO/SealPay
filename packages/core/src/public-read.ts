// 限定为公开 GET。只重试一次瞬时网络错误或上游繁忙，禁止在写入和签名接口复用。
export async function publicRead(url: string, fetcher: typeof fetch = fetch) {
  const get = () =>
    fetcher(url, {
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
  try {
    const response = await get();
    if (![502, 503, 504].includes(response.status)) return response;
    await response.body?.cancel();
  } catch (error) {
    if (
      !(error instanceof TypeError) &&
      !(error instanceof DOMException && error.name === "TimeoutError")
    )
      throw error;
  }
  await new Promise((resolve) => setTimeout(resolve, 1050));
  return get();
}
