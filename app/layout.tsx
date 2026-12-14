import type { Metadata } from 'next';
import { IBM_Plex_Mono, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const ibmPlexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-ibm-plex-mono',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Kuroji ASCII 3D Engine',
  description:
    'Isometric 3D WebGL2 engine with real-time GLSL ASCII post-processing shader and F1 raw 3D debug inspection.',
  openGraph: {
    title: 'Kuroji ASCII 3D Engine',
    description:
      'Isometric 3D WebGL2 engine with real-time GLSL ASCII post-processing shader and F1 raw 3D debug inspection.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Kuroji ASCII 3D Engine',
    description:
      'Isometric 3D WebGL2 engine with real-time GLSL ASCII post-processing shader and F1 raw 3D debug inspection.',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="pt-BR"
      className={`${ibmPlexMono.variable} ${jetbrainsMono.variable} dark`}
    >
      <body
        suppressHydrationWarning
        className="bg-[#050C14] text-[#E6EDF3] antialiased overflow-hidden select-none font-mono"
      >
        {children}
      </body>
    </html>
  );
}
