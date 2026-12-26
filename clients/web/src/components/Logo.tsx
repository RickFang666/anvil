/**
 * Anvil brand marks, inline and dependency-free.
 *
 * `LogoMark` is the faceted amber anvil-and-spark mark (64-unit grid, same geometry as
 * docs/assets/brand/logo-mark.svg). It is decorative: put it beside the "Anvil" label or inside the
 * amber-tinted brand tile. `LogoWordmark` is the custom "Anvil" lettering in `currentColor`, so the
 * surrounding text colour sets its tone. Together they form the horizontal lockup:
 *
 *   <LogoMark size={28} />
 *   <LogoWordmark className="h-5 w-auto text-fg" />
 */

const SPARK = "M49.5 2.5 Q51.1 9.4 58 11 Q51.1 12.6 49.5 19.5 Q47.9 12.6 41 11 Q47.9 9.4 49.5 2.5 Z";
const BODY =
	"M24.5 30.5 H45.5 V31.5 C43 32.9 41.8 35.3 41.8 38.2 C41.8 41.1 43.1 43.6 45.4 45.1 C46.2 45.5 46.9 46.1 47.5 46.8 " +
	"L56.6 52.4 C57.9 53.2 58.5 54.3 58.5 55.3 Q58.5 56.5 57.2 56.5 H12.8 Q11.5 56.5 11.5 55.3 C11.5 54.3 12.1 53.2 13.4 52.4 " +
	"L22.5 46.8 C23.1 46.1 23.8 45.5 24.6 45.1 C26.9 43.6 28.2 41.1 28.2 38.2 C28.2 35.3 27 32.9 24.5 31.5 Z";
const FACE =
	"M17.5 20.5 H56 Q58.5 20.5 58.5 23 V29 Q58.5 31.5 56 31.5 H17.5 C13.5 31.4 9 30.9 5.8 29.5 Q4 28.8 4 27.5 " +
	"Q4 26.2 5.8 25.5 C9 24.1 13.5 21.6 17.5 20.5 Z";

/** The Anvil mark: an anvil struck by a spark, in the brand amber gradient. Decorative (aria-hidden). */
export function LogoMark({ size = 24, className }: { size?: number; className?: string }) {
	return (
		<svg
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 64 64"
			width={size}
			height={size}
			className={className}
			aria-hidden="true"
			focusable="false"
		>
			<defs>
				<linearGradient id="anvil-mark-top" x1="8" y1="20" x2="56" y2="34" gradientUnits="userSpaceOnUse">
					<stop offset="0" stopColor="#fde68a" />
					<stop offset="1" stopColor="#fbbf24" />
				</linearGradient>
				<linearGradient id="anvil-mark-body" x1="22" y1="32" x2="46" y2="58" gradientUnits="userSpaceOnUse">
					<stop offset="0" stopColor="#f59e0b" />
					<stop offset="1" stopColor="#d97706" />
				</linearGradient>
				<linearGradient id="anvil-mark-spark" x1="41" y1="2" x2="58" y2="20" gradientUnits="userSpaceOnUse">
					<stop offset="0" stopColor="#fde68a" />
					<stop offset="1" stopColor="#fbbf24" />
				</linearGradient>
			</defs>
			<g transform="translate(.75 2.5)">
				<path fill="url(#anvil-mark-spark)" d={SPARK} />
				<path fill="url(#anvil-mark-body)" d={BODY} />
				<path fill="url(#anvil-mark-top)" d={FACE} />
			</g>
		</svg>
	);
}

/** Geometric monoline "Anvil" lettering (stroke 10 on a 64-unit grid), drawn in `currentColor`. */
const WORDMARK_PATHS = [
	"M10 63 L27 19 L44 63 M15.5 49 H38.5", // A
	"M56 63 V33 M56 45 C56 38 60.5 33 67 33 C73.5 33 78 38 78 45 V63", // n
	"M89 33 L101 63 L113 33", // v
	"M125 33 V63", // i stem
	"M137 17 V63", // l
];

/** The custom "Anvil" wordmark in `currentColor` (e.g. `text-fg` on dark, `text-accent-ink` on amber). */
export function LogoWordmark({ className }: { className?: string }) {
	return (
		<svg
			xmlns="http://www.w3.org/2000/svg"
			viewBox="4.5 11.5 138 57"
			width={58}
			height={24}
			className={className}
			fill="none"
			stroke="currentColor"
			strokeWidth={10}
			strokeLinecap="round"
			strokeLinejoin="round"
			role="img"
			aria-label="Anvil"
		>
			{WORDMARK_PATHS.map((d) => (
				<path key={d} d={d} />
			))}
			<circle cx={125} cy={18} r={5.3} fill="currentColor" stroke="none" />
		</svg>
	);
}
