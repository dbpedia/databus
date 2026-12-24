function buildLookupSearchUrl(baseUrl, query) {
  const url = new URL(`${baseUrl.replace(/\/$/, '')}/api/search`);
  for (const [name, value] of Object.entries(query)) {
    url.searchParams.append(name, String(value));
  }
  return url.toString();
}

module.exports = buildLookupSearchUrl;
