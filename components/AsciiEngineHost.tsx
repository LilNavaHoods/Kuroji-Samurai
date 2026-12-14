'use client';

import { useEffect, useRef } from 'react';
import { mountAsciiEngine } from '@/src/main';

/**
 * Isolated WebGL host component mounting the Three.js + ASCII engine once without
 * React reconciliation overhead inside the render loop.
 */
export default function AsciiEngineHost() {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const engine = mountAsciiEngine(container);
    return () => {
      engine.dispose();
    };
  }, []);

  return (
    <main
      ref={containerRef}
      className="relative w-screen h-screen overflow-hidden bg-[#050C14]"
      aria-label="Kuroji 3D ASCII Viewport"
    />
  );
}
