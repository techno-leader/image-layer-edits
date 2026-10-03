/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // sharp is a native module: load it from node_modules at run time, never bundle it.
  experimental: { serverComponentsExternalPackages: ['sharp'] },
};

module.exports = nextConfig;
