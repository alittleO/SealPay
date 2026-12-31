// 仅转发符合 C2SP 格式的公开只读瓦片，不传递 Cookie、授权头及用户输入的上游主机。
export async function onRequestGet({ request }) {
  const path = new URL(request.url).pathname.slice(4);
  if (
    !/^\/tile\/(?:entries|\d{1,2})\/(?:x\d{3}\/){0,6}\d{3}(?:\.p\/\d{1,3})?$/.test(
      path,
    )
  )
    return new Response(null, { status: 404 });
  // Workers 支持手动重定向。绝不跟随上游跳转，也不把错误页当作证明瓦片。
  try {
    const tile = await fetch("https://log.agentsonintents.com" + path, {
      redirect: "manual",
    });
    if (tile.status !== 200)
      return new Response(null, { status: tile.status === 404 ? 404 : 502 });
    return new Response(tile.body, {
      headers: { "Content-Type": "application/octet-stream" },
    });
  } catch {
    return new Response(null, { status: 502 });
  }
}
