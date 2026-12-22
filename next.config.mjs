/** @type {import('next').NextConfig} */
const nextConfig = {
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: 'picsum.photos' },
      { protocol: 'https', hostname: 'images.unsplash.com' },
      { protocol: 'https', hostname: 'gazetadealphaville.com.br' },
      { protocol: 'https', hostname: '*.ondigitalocean.app' },
    ],
  },
  // Painel de publicação (mesmo painel do JCA): a tela é um HTML estático e fala com /api/painel.
  async rewrites() {
    return [{ source: '/admin', destination: '/painel.html' }];
  },
  async headers() {
    const painel = [
      { key: 'Cache-Control', value: 'no-store' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'same-origin' },
      { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
    ];
    return [
      { source: '/admin', headers: painel },
      { source: '/painel.html', headers: painel },
    ];
  },
};

export default nextConfig;
