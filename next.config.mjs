/** All assets are local. No image optimizer, remote fonts or telemetry service is used. */
const config = {
  output: 'standalone',
  // Runtime accounts, ledger databases and service secrets are supplied by the
  // launcher. They must never be copied into a distributable website build.
  outputFileTracingExcludes: {'/*': ['./data/**/*', './credentials/**/*', './.env', './.env.local']},
  poweredByHeader: false,
  // Keep the Node proof worker external during SSR; client builds use its browser export.
  serverExternalPackages: ['@semaphore-protocol/core', '@semaphore-protocol/proof'],
  images: { unoptimized: true },
  experimental: { cpus: 2 },
  async headers() {
    return [{ source: '/:path*', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
      { key: 'Content-Security-Policy', value: `default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${process.env.NODE_ENV==='development'?" 'unsafe-eval'":''}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'` }
    ] }];
  }
};
export default config;
