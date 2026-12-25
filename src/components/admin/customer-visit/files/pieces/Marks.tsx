import type { CustomerFile } from "../use-files";

export type FileMark = CustomerFile["marks"][number];

/** What someone drew over a picture, kept apart from it. Points are fractions of the picture. */
export function Marks({ marks, ratio, cover = false }: { marks: readonly FileMark[]; /** The picture's width over its height, so lines sit where they were drawn. */ ratio: number; cover?: boolean }) {
  if (!marks.length) return null;
  const width = 1000 * ratio;
  return (
    <svg viewBox={`0 0 ${width} 1000`} preserveAspectRatio={cover ? "xMidYMid slice" : "none"} aria-hidden className="pointer-events-none absolute inset-0 size-full">
      {marks.map((mark, index) => {
        const points = mark.points.map(point => [point.x * width, point.y * 1000]);
        const [first, last] = [points[0], points.at(-1)];
        const stroke = { fill: "none", stroke: mark.color, strokeWidth: 3, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, vectorEffect: "non-scaling-stroke" };
        if (!first || !last) return null;
        if (mark.tool === "text") return <text key={index} x={first[0]} y={first[1]} fill={mark.color} fontSize={40}>{mark.text}</text>;
        if (mark.tool === "circle") return <ellipse key={index} cx={(first[0] + last[0]) / 2} cy={(first[1] + last[1]) / 2} rx={Math.abs(last[0] - first[0]) / 2} ry={Math.abs(last[1] - first[1]) / 2} {...stroke} />;
        return <polyline key={index} points={points.map(point => point.join(",")).join(" ")} {...stroke} />;
      })}
    </svg>
  );
}
