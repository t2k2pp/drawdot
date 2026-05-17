export const ALLOWED_SIZES = [8, 16, 32, 64, 128] as const;

export type CanvasSize = (typeof ALLOWED_SIZES)[number];
export type PaletteSlot = "primary" | "secondary";
export type ColorString = string;

export interface Palette {
  primary: ColorString;
  secondary: ColorString;
}

export interface CanvasDocument {
  version: 1;
  width: number;
  height: number;
  palette: Palette;
  pixels: ColorString[];
}

export interface CreateCanvasOptions {
  canvasPath: string;
  size: CanvasSize;
  background: ColorString;
}

export interface InspectResult {
  canvasPath: string;
  pngPath: string;
  width: number;
  height: number;
  palette: Palette;
  nonTransparentPixels: number;
}

export interface Point2D { x: number; y: number }

export type DrawCommand =
  | { op: "palette.set"; slot: PaletteSlot; color: string }
  | { op: "dot"; x: number; y: number; color?: string; slot?: PaletteSlot }
  | { op: "erase"; x: number; y: number }
  | { op: "line"; x1: number; y1: number; x2: number; y2: number; color?: string; slot?: PaletteSlot; thickness?: number }
  | { op: "rect"; x: number; y: number; w: number; h: number; color?: string; slot?: PaletteSlot }
  | { op: "rect.fill"; x: number; y: number; w: number; h: number; color?: string; slot?: PaletteSlot }
  | { op: "fill"; x: number; y: number; color?: string; slot?: PaletteSlot }
  | { op: "circle"; cx: number; cy: number; r: number; color?: string; slot?: PaletteSlot; thickness?: number }
  | { op: "circle.fill"; cx: number; cy: number; r: number; color?: string; slot?: PaletteSlot }
  | { op: "ellipse"; cx: number; cy: number; rx: number; ry: number; color?: string; slot?: PaletteSlot; thickness?: number }
  | { op: "ellipse.fill"; cx: number; cy: number; rx: number; ry: number; color?: string; slot?: PaletteSlot }
  | { op: "polyline"; points: Array<[number, number]>; color?: string; slot?: PaletteSlot; thickness?: number; closed?: boolean }
  | { op: "polyline.fill"; points: Array<[number, number]>; color?: string; slot?: PaletteSlot }
  | { op: "region.copy_paste"; srcX: number; srcY: number; w: number; h: number; dstX: number; dstY: number; flipH?: boolean; flipV?: boolean }
  | { op: "text"; x: number; y: number; text: string; color?: string; slot?: PaletteSlot; scale?: number; spacing?: number; font?: "ascii" | "jp" };

export interface ApplyResult extends InspectResult {
  appliedCommands: number;
}
