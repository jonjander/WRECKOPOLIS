// Self-signed TLS certificate for local/LAN testing of the web build (pure Node: crypto only, hand-rolled DER).
//   makeSelfSigned({cn, dns:[...], ips:[...], days}) -> {cert: PEM, key: PEM}
// ECDSA P-256 / SHA-256, X.509 v3 with subjectAltName (DNS + IP), serverAuth EKU. For testing only: browsers show a
// warning until the cert is trusted manually; never use it for a real deployment (use a host with real HTTPS).
import crypto from 'node:crypto';

function len(n) {
  if (n < 0x80) return Buffer.from([n]);
  const b = []; while (n > 0) { b.unshift(n & 0xff); n >>= 8; }
  return Buffer.from([0x80 | b.length, ...b]);
}
const tlv = (tag, ...parts) => { const c = Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p)))); return Buffer.concat([Buffer.from([tag]), len(c.length), c]); };
const seq = (...p) => tlv(0x30, ...p);
const set = (...p) => tlv(0x31, ...p);
function oid(s) {
  const n = s.split('.').map(Number), out = [40 * n[0] + n[1]];
  for (const v of n.slice(2)) { const b = []; let x = v; do { b.unshift(x & 0x7f); x = Math.floor(x / 128); } while (x > 0); for (let i = 0; i < b.length - 1; i++) b[i] |= 0x80; out.push(...b); }
  return tlv(0x06, Buffer.from(out));
}
function int(buf) { if (buf[0] & 0x80) buf = Buffer.concat([Buffer.from([0]), buf]); return tlv(0x02, buf); }
function utc(d) { const p = (x) => String(x).padStart(2, '0'); return tlv(0x17, Buffer.from(`${p(d.getUTCFullYear() % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`)); }
const name = (cn) => seq(set(seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(cn, 'utf8')))));
function ipBytes(ip) {
  if (ip.includes(':')) { // IPv6 (full or :: compressed)
    const [a, b = ''] = ip.split('::'); const ha = a ? a.split(':') : [], hb = b ? b.split(':') : [];
    const all = [...ha, ...Array(8 - ha.length - hb.length).fill('0'), ...hb];
    return Buffer.from(all.flatMap((h) => { const v = parseInt(h || '0', 16); return [v >> 8, v & 0xff]; }));
  }
  return Buffer.from(ip.split('.').map(Number));
}

export function makeSelfSigned({ cn = 'Wreckopolis local test', dns = ['localhost'], ips = ['127.0.0.1'], days = 365 } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const sigAlg = seq(oid('1.2.840.10045.4.3.2'));
  const now = new Date(Date.now() - 60000), end = new Date(Date.now() + days * 86400000);
  const san = seq(...dns.map((d) => tlv(0x82, Buffer.from(d))), ...ips.map((ip) => tlv(0x87, ipBytes(ip))));
  const ext = (id, critical, val) => seq(oid(id), ...(critical ? [tlv(0x01, Buffer.from([0xff]))] : []), tlv(0x04, val));
  const extensions = tlv(0xa3, seq(
    ext('2.5.29.17', false, san),                                             // subjectAltName
    ext('2.5.29.19', true, seq()),                                            // basicConstraints: not a CA
    ext('2.5.29.15', true, tlv(0x03, Buffer.from([0x05, 0xa0]))),             // keyUsage: digitalSignature, keyEncipherment
    ext('2.5.29.37', false, seq(oid('1.3.6.1.5.5.7.3.1'))),                   // extKeyUsage: serverAuth
  ));
  const tbs = seq(tlv(0xa0, int(Buffer.from([2]))), int(crypto.randomBytes(12)), sigAlg, name(cn), seq(utc(now), utc(end)), name(cn), spki, extensions);
  const sig = crypto.sign('sha256', tbs, { key: privateKey, dsaEncoding: 'der' });
  const der = seq(tbs, sigAlg, tlv(0x03, Buffer.concat([Buffer.from([0]), sig])));
  const cert = '-----BEGIN CERTIFICATE-----\n' + der.toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END CERTIFICATE-----\n';
  const key = privateKey.export({ type: 'pkcs8', format: 'pem' });
  new crypto.X509Certificate(cert); // sanity: throws if the DER is malformed
  return { cert, key };
}
