// Docusaurus still requires `html-minifier-terser`, which has known
// vulnerabilities and no fixed version. Its maintained successor is
// `html-minifier`, which is an ES module, so it cannot be required directly.
// Remove this folder, and its entries in docs/package.json, once Docusaurus
// no longer depends on `html-minifier-terser`.
exports.minify = async (html, options = {}) => {
  const { minify } = await import('html-minifier');
  const {
    removeScriptTypeAttributes,
    removeStyleLinkTypeAttributes,
    sortClassName,
    ...rest
  } = options;
  // html-minifier renamed these options.
  return minify(html, {
    ...rest,
    removeDefaultTypeAttributes: Boolean(
      removeScriptTypeAttributes && removeStyleLinkTypeAttributes,
    ),
    sortClassNames: Boolean(sortClassName),
  });
};
