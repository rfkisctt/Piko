import type { GlassOptics } from "nico-glass-kit";

/**
 * Piko's one Liquid Glass recipe.
 *
 * Exact parameters configured to match the playground preset: Blur 0px,
 * Saturation 100%, Brightness 1.10, Tint auto, Tint strength 20%, Map scale
 * 35%, Refraction 100%, Depth 20px, Curvature 0.20, Dispersion 100%,
 * Highlight 100%, Elasticity 0, Radius 32px.
 *
 * The notch imports it for every control surface and the Desktop Clock imports
 * the same object for its plate. A second set of numbers would be a second
 * material, which is exactly what the app must not grow.
 */
export const NICO_GLASS_OPTICS: Partial<GlassOptics> = {
  blur: 0,
  saturation: 100,
  brightness: 1.1,
  tintStrength: 0.2,
  refraction: 1,
  depth: 20,
  curvature: 0.2,
  dispersion: 1,
};
