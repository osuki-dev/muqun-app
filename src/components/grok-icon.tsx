import { AppIcon } from '@/icons/app-icon';

/** Artwork provenance is recorded in assets/glyphs/README.md. */
export function GrokIcon({ size = 18, color }: { size?: number; color: string }) {
  return <AppIcon name="brand-grok" size={size} color={color} />;
}
