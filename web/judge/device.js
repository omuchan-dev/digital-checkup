// device.js: 旧 build() の device 部分（status を除く）。scrub は build.js が通す。
export function deviceOut(facts) {
  const o = {};
  for (const [k, v] of Object.entries(facts.device || {})) if (k !== 'status') o[k] = v;
  return o;
}
