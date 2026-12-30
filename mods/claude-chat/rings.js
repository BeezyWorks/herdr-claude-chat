// The usage badge: two concentric progress rings drawn as vector paths, so they stay sharp at any size.
import { div, PathBuilder } from "gpui-kit";

const FULL = 99.99;

function circle(center, radius, width) {
  return PathBuilder.stroke(width)
    .move_to(center, center - radius)
    .arc_to(radius, radius, 0, false, true, center, center + radius)
    .arc_to(radius, radius, 0, false, true, center, center - radius)
    .build();
}

function arc(center, radius, width, percent) {
  const share = Math.min(FULL, percent) / 100;
  const angle = share * 2 * Math.PI;
  return PathBuilder.stroke(width)
    .move_to(center, center - radius)
    .arc_to(radius, radius, 0, share > 0.5, true, center + radius * Math.sin(angle), center - radius * Math.cos(angle))
    .build();
}

const layer = (path, color) => globalThis.window.paint_path(path, color).absolute().top(0).left(0).size_full();

export function usageRings({ size, week, fiveHour, weekColor, fiveHourColor, track }) {
  const center = size / 2;
  const width = Math.max(2, size * 0.1);
  const outer = center - width / 2 - 0.5;
  const inner = outer - width * 1.45;
  const ring = (radius, percent, color) => [
    layer(circle(center, radius, width), track),
    ...(percent > 0 ? [layer(arc(center, radius, width, percent), color)] : []),
  ];
  return div().relative().flex_none().w(size).h(size)
    .children([...ring(outer, week, weekColor), ...ring(inner, fiveHour, fiveHourColor)]);
}
