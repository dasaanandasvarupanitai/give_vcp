/** @type {import('next').NextConfig} */

// CSP deliberately REMOVED: it shipped with a fetch-blocking symptom on the
// user's browser (HTTP 0 on /api/* while pages painted) and the exact blocked
// origin was never confirmed from the console. Re-add only with a captured
// console violation so the allowlist matches reality.
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Honored only over HTTPS — harmless on localhost, protects the VPS.
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  {
    key: "Permissions-Policy",
    value: "camera=(self), microphone=(self), display-capture=(self), fullscreen=*, autoplay=*",
  },
];

const nextConfig = {
  output: "standalone",
  reactStrictMode: true,
  async headers() {
    return [
      {
        // Segmentation models never change unless renamed — cache on the
        // device forever so the 16MB downloads exactly once per device.
        source: "/models/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
        ],
      },
      {
        // Never allow browser/bfcache to resurrect an ended meeting room or stale session check.
        source: "/room/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store, no-cache, must-revalidate, max-age=0" },
        ],
      },
      {
        source: "/api/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store, no-cache, must-revalidate, max-age=0" },
        ],
      },
      {
        source: "/:path*",
        headers: securityHeaders,
      },
    ];
  },
};

module.exports = nextConfig;

