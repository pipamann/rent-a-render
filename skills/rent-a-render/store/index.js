// Drop box between rented GPUs and your computer. Every request needs an address that
// rent_a_render.py signed for one file and one hour, so the rented machines never see the secret.
const bytes = (s) => new TextEncoder().encode(s);

export default {
  async fetch(request, env) {
    const url = new URL(request.url), name = url.pathname.slice(1), until = url.searchParams.get('until'), sig = url.searchParams.get('sig') ?? '';
    const no = new Response('invalid or expired address', { status: 403 });
    if (!/^[0-9a-f]{16}$/.test(name) || !/^[0-9a-f]{64}$/.test(sig) || !(Number(until) > Date.now() / 1000)) return no;
    const key = await crypto.subtle.importKey('raw', bytes(env.SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    const given = Uint8Array.from(sig.match(/../g), (b) => parseInt(b, 16));
    if (!(await crypto.subtle.verify('HMAC', key, given, bytes(`${request.method} ${name} ${until}`)))) return no;
    if (request.method === 'PUT') return await env.BUCKET.put(name, request.body), new Response('ok');
    if (request.method === 'DELETE') return await env.BUCKET.delete(name), new Response('ok');
    const file = await env.BUCKET.get(name);
    return file ? new Response(file.body, { headers: { 'content-length': file.size } }) : new Response('not found', { status: 404 });
  },
};
