/** 共用的单色线性图标。读屏名称由旁边的文字或按钮提供。 */
const paths = {
  save: 'M5 3h12l4 4v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM7 3v6h9V3M7 21v-8h10v8',
  load: 'M3 19V5a1 1 0 0 1 1-1h5l3 3h7a1 1 0 0 1 1 1v3M3 19l3-8h16l-3 8H3Z',
  palm: 'M6.8 13V5a1.75 1.75 0 0 1 3.5 0V3.4a1.75 1.75 0 0 1 3.5 0V5a1.75 1.75 0 0 1 3.5 0v3a1.75 1.75 0 0 1 3.5 0v6.3a7.6 7.6 0 0 1-7.6 7.6c-3 0-5.1-1.2-6.8-3.5l-4-5.6a1.8 1.8 0 0 1 2.8-2.2ZM10.3 5v5.2M13.8 5v4.8M17.3 8v3.3',
  camera: 'M3 7h4l2-3h6l2 3h4a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1ZM16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  model: 'M12 2 3 7v10l9 5 9-5V7ZM3 7l9 5 9-5m-9 5v10',
  garment: 'm8 3-6 3 2 5 3-1v11h10V10l3 1 2-5-6-3a4 4 0 0 1-8 0Z',
  wind: 'M3 8h9a3 3 0 1 0-3-3M2 12h17a3 3 0 1 0-3-3M4 16h10a3 3 0 1 1-3 3',
  pose: 'M14.5 4.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM3 8l9 2 9-2M12 10v5m-5 7 5-7 5 7',
  shading: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 3v18m3-16v14m3-13v12',
  light: 'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  view: 'M3 9V4h5m8 0h5v5M3 15v5h5m8 0h5v-5M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  settings: 'M10.2 5.3L10.4 2.7L13.6 2.7L13.8 5.3L15.4 6.0L17.4 4.3L19.7 6.6L18.0 8.6L18.7 10.2L21.3 10.4L21.3 13.6L18.7 13.8L18.0 15.4L19.7 17.4L17.4 19.7L15.4 18.0L13.8 18.7L13.6 21.3L10.4 21.3L10.2 18.7L8.6 18.0L6.6 19.7L4.3 17.4L6.0 15.4L5.3 13.8L2.7 13.6L2.7 10.4L5.3 10.2L6.0 8.6L4.3 6.6L6.6 4.3L8.6 6.0ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  adjust: 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm6 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
};

export type IconName = keyof typeof paths;

export function icon(name: IconName): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}
