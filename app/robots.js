// Internal company app: keep it out of Google and every other search engine.
export default function robots() {
  return { rules: [{ userAgent: "*", disallow: "/" }] };
}
