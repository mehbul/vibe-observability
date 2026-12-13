// Browser-compatible, no networking or credentials. Returns an untrusted hint.
const position = value => Number.isSafeInteger(value) && value > 0 && value <= 999999;
export const browserAsset = value => typeof value === "string" && value.length <= 160 &&
  /\.(?:mjs|cjs|js)$/.test(value) &&
  value.split("/").every(part => /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(part));

export function captureBrowserFrame(error, {assetBase, assets, buildDigest} = {}) {
  try {
    if (!(error instanceof Error) || typeof buildDigest !== "string" || !/^[a-f0-9]{64}$/.test(buildDigest) ||
        !Array.isArray(assets) || !assets.length || assets.length > 16 || !assets.every(browserAsset)) return null;
    const base = new URL(assetBase);
    if (!["http:", "https:"].includes(base.protocol) || base.origin !== globalThis.location?.origin ||
        base.username || base.password || base.search || base.hash || !base.pathname.endsWith("/")) return null;
    const stack = error.stack, header = Error.prototype.toString.call(error) + "\n";
    if (typeof stack !== "string" || stack.length > 65536 || !stack.startsWith(header)) return null;
    // Inspect only the first direct V8 frame; never fall back to a lower caller.
    const top = stack.slice(header.length).split("\n", 1)[0];
    const match = /^    at (?:(?:new )?[A-Za-z_$][A-Za-z0-9_$.]* \((https?:\/\/[^()\s]+):([1-9]\d{0,5}):([1-9]\d{0,5})\)|(https?:\/\/[^()\s]+):([1-9]\d{0,5}):([1-9]\d{0,5}))$/.exec(top);
    if (!match) return null;
    const prefix = base.href;
    const url = match[1] ?? match[4];
    if (!url.startsWith(prefix)) return null;
    const asset = url.slice(prefix.length), line = Number(match[2] ?? match[5]), column = Number(match[3] ?? match[6]);
    if (!browserAsset(asset) || !assets.includes(asset) || !position(line) || !position(column)) return null;
    return {asset,line,column,buildDigest};
  } catch { return null; }
}

export function browserFrameHint(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === 4 && ["asset","line","column","buildDigest"].every(key=>Object.hasOwn(value,key)) &&
    browserAsset(value.asset) && position(value.line) && position(value.column) &&
    typeof value.buildDigest === "string" && /^[a-f0-9]{64}$/.test(value.buildDigest));
}
