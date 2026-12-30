/** The logo: five letters in one square. Colour on dark blocks, clear glass in the top bar. The page gives it its size and name. */
const COLOUR: [string, string][] = [
  ["#5b80ff", "M252 0C391 0 496 96 496 210V310C496 424 391 518 252 518C113 518 0 402 0 259S113 0 252 0ZM216 171a54 54 0 1 0 0 108a54 54 0 1 0 0-108Z"],
  ["#5b80ff", "M504 0H696V176H818V0H1000V518H818V342H696V518H504Z"],
  ["#ff5fa6", "M150 526H396V672H198a14 14 0 0 0 0 28H270C340 700 396 764 396 850S340 1000 262 1000H0V852H204a14 14 0 0 0 0-28H150C62 824 0 762 0 676S62 526 150 526Z"],
  ["#ff7c74", "M404 526H562V686H660V526H812V1000H660V836H562V1000H404Z"],
  ["#ff9a2b", "M820 526H1000V1000H820Z"],
];
// Without colour, the letters need wider gaps to stay apart.
const CLEAR = "M240.8 0C373.7 0 474 91.9 474 201.1V296.8C474 406 373.7 496 240.8 496C108 496 0 384.9 0 248S108 0 240.8 0ZM206.4 163.8a51.6 51.6 0 1 0 0 103.2a51.6 51.6 0 1 0 0-103.2ZM526 0H696V176H818V0H1000V496H818V342H696V496H526ZM141.7 548H374V661H187a25 25 0 0 0 0 50H255C321.1 711 374 775 374 857S321.1 1000 247.4 1000H0V863H192.7a25 25 0 0 0 0-50H141.7C58.6 813 0 773 0 691S58.6 548 141.7 548ZM426 548H562V686H660V548H790V1000H660V836H562V1000H426ZM842 548H1000V1000H842Z";

export function Logo({ glass, className }: { glass?: boolean; className?: string }) {
  return (
    <svg className={className} viewBox={glass ? "-12 -12 1024 1024" : "0 0 1000 1000"} aria-hidden="true">
      {glass ? (
        <>
          <defs>
            <linearGradient id="logo-body" x1="0" y1="0" x2="0.35" y2="1"><stop offset="0" stopColor="#fff" stopOpacity="0.58" /><stop offset="0.55" stopColor="#fff" stopOpacity="0.2" /><stop offset="1" stopColor="#fff" stopOpacity="0.34" /></linearGradient>
            <linearGradient id="logo-edge" x1="0" y1="0" x2="0.5" y2="1"><stop offset="0" stopColor="#fff" /><stop offset="1" stopColor="#fff" stopOpacity="0.72" /></linearGradient>
          </defs>
          <path className="logo-glass" fillRule="evenodd" d={CLEAR} />
        </>
      ) : COLOUR.map(([fill, d], letter) => <path key={letter} fill={fill} fillRule="evenodd" d={d} />)}
    </svg>
  );
}
