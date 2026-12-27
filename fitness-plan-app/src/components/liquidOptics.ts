const maps = new Map<string, string>();
const cacheLimit = 48;
const maxMapSide = 420;

export function displacementMap(width: number, height: number, radius: number, index: number, curvature: number, edgeWidth: number) {
  const key = [width, height, radius, index, curvature, edgeWidth].join('/');
  const cached = maps.get(key);
  if (cached) {
    maps.delete(key);
    maps.set(key, cached);
    return cached;
  }

  const resolution = Math.min(1, maxMapSide / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(width * resolution));
  canvas.height = Math.max(1, Math.ceil(height * resolution));
  const context = canvas.getContext('2d');
  if (!context) return '';
  const pixels = context.createImageData(canvas.width, canvas.height);
  const bevel = Math.min(edgeWidth, width / 2, height / 2);
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  for (let row = 0; row < canvas.height; row++) {
    const y = (row + .5) * height / canvas.height - halfHeight;
    const edgeY = Math.abs(y) - (halfHeight - radius);
    for (let column = 0; column < canvas.width; column++) {
      const x = (column + .5) * width / canvas.width - halfWidth;
      const edgeX = Math.abs(x) - (halfWidth - radius);
      const outerX = Math.max(edgeX, 0);
      const outerY = Math.max(edgeY, 0);
      const length = Math.hypot(outerX, outerY);
      const distance = length + Math.min(Math.max(edgeX, edgeY), 0) - radius;
      const offset = (row * canvas.width + column) * 4;
      let dx = 0, dy = 0;
      if (distance <= 0 && distance > -bevel) {
        const t = 1 + distance / bevel;
        // The flat center joins the bevel tangentially. Its slope grows quadratically toward the rim.
        const incidence = Math.atan(curvature * t * t);
        const transmitted = Math.asin(Math.sin(incidence) / index);
        const deflection = Math.min(.46, Math.tan(incidence - transmitted) * .72);
        const normalX = length ? outerX / length : Number(edgeX >= edgeY);
        const normalY = length ? outerY / length : Number(edgeY > edgeX);
        dx = -Math.sign(x) * normalX * deflection;
        dy = -Math.sign(y) * normalY * deflection;
      }
      pixels.data[offset] = Math.round(255 * (.5 + dx));
      pixels.data[offset + 1] = Math.round(255 * (.5 + dy));
      pixels.data[offset + 2] = 128;
      pixels.data[offset + 3] = 255;
    }
  }
  context.putImageData(pixels, 0, 0);
  const image = canvas.toDataURL('image/png');
  maps.set(key, image);
  if (maps.size > cacheLimit) {
    const oldest = maps.keys().next();
    if (!oldest.done) maps.delete(oldest.value);
  }
  return image;
}

export function supportsBackdropRefraction() {
  // Some engines accept this syntax but skip SVG displacement when painting the backdrop.
  return typeof navigator !== 'undefined' && /\b(?:Chrome|Chromium|HeadlessChrome)\/\d+/.test(navigator.userAgent)
    && !/\b(?:iPhone|iPad|iPod)\b/.test(navigator.userAgent)
    && typeof CSS !== 'undefined' && CSS.supports('backdrop-filter', 'url("#liquid-glass")');
}
