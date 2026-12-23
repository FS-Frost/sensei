// Escritura: trazos de KanjiVG y comparación con lo dibujado (variaciones razonables sí; dirección u orden mal, no).
import { expect, test } from 'bun:test';
import { bestMatch, drawingQuality, fitFrame, matchStroke, parseKanjiVG, pathPoints, QUALITY, qualityLabel, resample, toTemplate, writingGrade, type Pt } from '../src/lib/strokes.ts';

// 十 de KanjiVG (dos trazos: horizontal y vertical), formato real con curvas relativas.
const JUU = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 109 109">
<g id="kvg:StrokePaths_05341"><g id="kvg:05341" kvg:element="十">
<path id="kvg:05341-s1" kvg:type="㇐" d="M13.5,54.18c2.07,0.43,5.89,0.49,7.96,0.43c18.29-0.5,49.19-2.82,69.05-2.59c3.45,0.04,5.53,0.21,7.27,0.42"/>
<path id="kvg:05341-s2" kvg:type="㇑" d="M53.48,12.5c1.03,1.03,1.79,2.62,1.79,4.12c0,15.38-0.02,71.38-0.02,80.38"/>
</g></g></svg>`;

const jitter = (pts: Pt[], amp: number, seed = 1) => {
	let x = seed;
	const rnd = () => ((x = (x * 9301 + 49297) % 233280) / 233280 - 0.5) * 2;
	return pts.map((p) => ({ x: p.x + rnd() * amp, y: p.y + rnd() * amp }));
};

test('parse de KanjiVG: trazos en orden y puntos de las curvas', () => {
	const strokes = parseKanjiVG(JUU);
	expect(strokes).toHaveLength(2);
	const h = pathPoints(strokes[0]);
	expect(h[0]).toEqual({ x: 13.5, y: 54.18 });
	expect(h.at(-1)!.x).toBeCloseTo(98.0, 0); // horizontal: termina a la derecha
	const v = pathPoints(strokes[1]);
	expect(v.at(-1)!.y).toBeCloseTo(97.0, 0); // vertical: termina abajo
	expect(resample(h, 32)).toHaveLength(32);
	expect(pathPoints('M10,10 L20,10 H30 V40 Z').at(-1)).toEqual({ x: 10, y: 10 });
});

test('acepta un trazo a mano (tembloroso, algo desplazado); rechaza dirección invertida y otro trazo', () => {
	const [h, v] = parseKanjiVG(JUU).map((d) => pathPoints(d));
	const hand = jitter(resample(h, 20).map((p) => ({ x: p.x + 3, y: p.y + 4 })), 3);
	expect(matchStroke(hand, h).ok).toBe(true);
	const rev = matchStroke([...hand].reverse(), h);
	expect(rev.ok).toBe(false);
	if (!rev.ok) expect(rev.reason).toBe('direction');
	expect(matchStroke(resample(v, 20), h).ok).toBe(false);
	const tiny = matchStroke([{ x: 50, y: 50 }, { x: 51, y: 50 }], h);
	expect(tiny.ok).toBe(false);
	// Orden: dibujar el vertical primero coincide con el «siguiente» que no toca.
	expect(bestMatch(resample(v, 20), [h, v])).toBe(1);
});

test('exigencia: dibujo más pequeño y desplazado vale en normal (con tu marco), no en estricta; la dirección cuenta siempre', () => {
	const [h, v] = parseKanjiVG(JUU).map((d) => pathPoints(d));
	// El alumno escribe el kanji al 60 % y desplazado hacia arriba a la izquierda.
	const mine = (pts: Pt[]) => jitter(resample(pts, 20).map((p) => ({ x: p.x * 0.6 + 4, y: p.y * 0.6 + 2 })), 1.5);
	const h1 = mine(h);
	expect(matchStroke(h1, h, 'strict').ok).toBe(false);
	// Primer trazo: aún no hay marco; en normal se acepta por la forma, con aviso.
	const first = matchStroke(h1, h, 'normal');
	expect(first.ok).toBe(true);
	if (first.ok) expect(first.note).toBe('shifted');
	// Segundo trazo: ya con el marco del primero, cae en su sitio.
	const frame = fitFrame([{ drawn: h1, expected: h }]);
	expect(frame.scale).toBeGreaterThan(0.45);
	const v1 = mine(v);
	expect(matchStroke(toTemplate(v1, frame), v, 'normal').ok).toBe(true);
	expect(matchStroke(v1, v, 'strict').ok).toBe(false);
	// Al revés no vale en ningún nivel.
	for (const lvl of ['relaxed', 'normal', 'strict'] as const) {
		const r = matchStroke([...toTemplate(v1, frame)].reverse(), v, lvl);
		expect(r.ok, lvl).toBe(false);
		if (!r.ok) expect(r.reason).toBe('direction');
	}
	// Otro trazo (vertical en lugar del horizontal) tampoco, en ningún nivel ni desplazado.
	for (const lvl of ['relaxed', 'normal'] as const) {
		expect(matchStroke(resample(v, 20), h, lvl).ok, lvl).toBe(false);
		expect(matchStroke(resample(h, 20), v, lvl).ok, lvl).toBe(false);
		expect(matchStroke(resample(h, 20).map((p) => ({ x: p.x * 0.7 + 10, y: p.y * 0.7 + 5 })), v, lvl).ok, lvl).toBe(false);
	}
});

test('forma: una raya recta no vale por un «<» aunque baje igual', () => {
	// く: de arriba a la derecha, al centro a la izquierda, abajo a la derecha. い (1er trazo): casi vertical.
	const ku: Pt[] = [{ x: 62, y: 18 }, { x: 36, y: 54 }, { x: 64, y: 92 }];
	const line: Pt[] = [{ x: 40, y: 20 }, { x: 42, y: 56 }, { x: 46, y: 90 }];
	for (const lvl of ['relaxed', 'normal'] as const) {
		expect(matchStroke(resample(line, 20), resample(ku, 20), lvl).ok, lvl).toBe(false);
		// Y el propio «<» a mano, algo más pequeño, sí.
		const mine = jitter(resample(ku, 20).map((p) => ({ x: p.x * 0.85 + 6, y: p.y * 0.85 + 4 })), 1.5);
		expect(matchStroke(mine, resample(ku, 20), lvl).ok, lvl).toBe(true);
		// Tembloroso (dedo en el móvil), varias semillas: sigue valiendo.
		for (const seed of [1, 7, 42]) {
			const shaky = jitter(resample(ku, 24), 3, seed);
			expect(matchStroke(shaky, resample(ku, 20), lvl).ok, `${lvl} semilla ${seed}`).toBe(true);
		}
	}
});

test('calificación según fallos', () => {
	expect(writingGrade(0)).toEqual({ correct: true, grade: 3 });
	expect(writingGrade(2)).toEqual({ correct: true, grade: 2 });
	expect(writingGrade(3)).toEqual({ correct: false, grade: 1 });
	// La mala letra baja a «Difícil», nunca a «Otra vez».
	expect(writingGrade(0, QUALITY.fair)).toEqual({ correct: true, grade: 3 });
	expect(writingGrade(0, QUALITY.fair - 1)).toEqual({ correct: true, grade: 2 });
	expect(writingGrade(0, 0)).toEqual({ correct: true, grade: 2 });
});

// Trazos reales de KanjiVG (CC BY-SA 3.0).
const REAL: Record<string, string[]> = {
	"永": [
		"M45.5,13.25c5.12,2.4,8.62,5.75,10.75,9",
		"M31.75,37.25c1.88,0.75,4.12,1,6.07,0.55c3.62-0.83,9.41-2.51,13.04-3.35c3-0.7,5.16,0.8,5.16,4.05c0,14.5-0.26,45.45-0.26,50c0,12-7.02,2.84-8.52,1.7",
		"M14.25,58.68c1.75,0.45,3.46,0.3,5-0.02c2.5-0.53,12.84-3.54,15.34-4.49c2.5-0.95,4.65,0.77,3.75,2.85C33.5,68.25,25.75,79.75,16,86.37",
		"M81.22,36.52c-0.1,1.11-0.78,2.03-1.52,2.7c-4.83,4.38-13.96,9.73-21.46,11.92",
		"M58,52.74c9.88,9.52,20.02,18.85,29.07,24.84c2.01,1.33,4.05,2.66,6.43,3.56"
	],
	"国": [
		"M19,16.82c1.09,1.09,1.61,2.51,1.61,4.41c0,14.65-0.22,44.9-0.22,71.53c0,1.95-0.06,3.86-0.09,5.75",
		"M21.52,18.67C41.38,16.75,74.03,13.5,85,13.5c3.38,0,5,1.85,5,5.25c0,15.36-0.04,47.89-0.08,70.62c0,1.68,0,3.31,0,4.88",
		"M35.12,33.88c1.32,0.28,4.2,0.44,5.51,0.28c10.47-1.29,20.62-2.54,28.62-3.13c2.02-0.15,3.88-0.19,5.56,0.04",
		"M52.8,34.89c0.96,0.97,1.47,2.48,1.47,3.81c0,3.99-0.13,24.74-0.09,33.55",
		"M37.58,52.16c1.79,0.22,3.41,0.14,5.36-0.08c7.56-0.83,17.56-1.99,25.38-2.8c1.25-0.13,4.02-0.15,5.89,0.17",
		"M31.08,75.14c1.54,0.36,3.85,0.28,5.19,0.16c9.98-0.92,25.85-2.67,37.03-3.54c2.15-0.17,5.04-0.18,6.12,0.13",
		"M67.75,56.62c3,1.75,6.12,5.12,8,8.38",
		"M21.5,93.01c14.25-0.51,48.38-1.89,67-2.51"
	],
	"あ": [
		"M31.01,33c0.88,0.88,2.75,1.82,5.25,1.75c8.62-0.25,20-2.12,29.5-4.25c1.51-0.34,4.62-0.88,6.62-0.5",
		"M49.76,17.62c0.88,1,1.82,3.26,1.38,5.25c-3.75,16.75-6.25,38.13-5.13,53.63c0.41,5.7,1.88,10.88,3.38,13.62",
		"M65.63,44.12c0.75,1.12,1.16,4.39,0.5,6.12c-4.62,12.26-11.24,23.76-25.37,35.76c-6.86,5.83-15.88,3.75-16.25-8.38c-0.34-10.87,13.38-23.12,32.38-26.74c12.42-2.37,27,1.38,30.5,12.75c4.05,13.18-3.76,26.37-20.88,30.49"
	],
	"ソ": [
		"M23.5,25.5c3.92,4.1,7.71,9.93,10.75,17.88",
		"M83.5,21c1.25,2.5,1.3,4.44,0.12,8.5c-5.87,20.38-26.24,49.5-45.62,61.25"
	],
	"食": [
		"M52.75,10.5c0.11,0.98-0.19,2.67-0.97,3.93C45,25.34,31.75,41.19,14,51.5",
		"M52.75,16.25c5.09,4.8,25.71,19.61,33.7,24.9c2.68,1.78,5.37,2.79,8.55,3.35",
		"M52.25,29.25c1,1,1.5,2.25,1.5,3.5c0,2,0,3,0,5.5",
		"M38,40c0.83,0.47,2.19,1,3.86,0.83c9.39-0.96,21.95-2.76,23.25-2.84c1.67-0.1,3.14,0.88,3.11,2.53C68.2,41.8,67,53.25,66.34,62.4c-0.07,0.94-0.13,1.36-0.13,1.99",
		"M40.83,51.73C47.25,51.25,59.5,50,66,49.75",
		"M40.69,63.9c7.04-0.52,16.55-1.62,24.6-2.04",
		"M38.25,40.25c1.12,1.12,1.5,2.62,1.5,4c0,9.12,0,43.62,0,47.25c0,4,1,4.88,4.12,2.88c2.93-1.87,6.75-5.25,10.88-8.38",
		"M74,64c0.25,1.25,0.09,2.57-0.75,3.5c-3.5,3.88-4.5,4.88-7.25,7.5",
		"M51.5,71C55.75,71,77,90,81,92.75c2.49,1.71,4.62,2.62,7.5,3.5"
	]
};
const chars = Object.entries({ ...REAL, 十: parseKanjiVG(JUU) }).map(([c, ds]) => [c, ds.map((x) => pathPoints(x))] as const);

/** Gira y escala un trazo alrededor de su centro. */
const warp = (pts: Pt[], deg: number, k: number) => {
	const p = resample(pts, 24);
	const cx = p.reduce((s, q) => s + q.x, 0) / p.length;
	const cy = p.reduce((s, q) => s + q.y, 0) / p.length;
	const r = (deg * Math.PI) / 180;
	return p.map((q) => {
		const x = (q.x - cx) * k;
		const y = (q.y - cy) * k;
		return { x: cx + x * Math.cos(r) - y * Math.sin(r), y: cy + x * Math.sin(r) + y * Math.cos(r) };
	});
};
/** Pulso de dedo: cada trazo un poco corrido y con ondulación suave. */
const hand = (pts: Pt[], seed: number) =>
	resample(pts, 24).map((q, i) => ({ x: q.x + Math.sin(seed * 7.3) * 1.3 + Math.sin(i * 0.5 + seed), y: q.y + Math.cos(seed * 5.1) * 1.3 + Math.cos(i * 0.45 + seed * 2) }));

test('calidad: un solo trazo girado 20° o de la mitad de largo nunca es «Perfecto»', () => {
	for (const [c, exp] of chars)
		for (let k = 0; k < exp.length; k++)
			for (const [deg, len, flaw] of [[20, 1, 'angle'], [-20, 1, 'angle'], [0, 0.5, 'short']] as const) {
				const q = drawingQuality(exp.map((e, i) => ({ drawn: i === k ? warp(e, deg, len) : e, expected: e })), 'normal');
				expect(q.score, `${c} trazo ${k + 1} ${flaw}`).toBeLessThan(QUALITY.perfect);
				expect(q.strokes[k].score).toBe(Math.min(...q.strokes.map((s) => s.score)));
				if (exp.length > 3) expect(q.strokes[k].flaw, `${c} trazo ${k + 1}`).toBe(flaw);
			}
});

test('calidad: pulso normal ≥ 90; en pequeño conserva la nota salvo en estricta', () => {
	for (const [c, exp] of chars)
		for (const seed of [1, 2, 3, 4, 5]) {
			const pairs = exp.map((e, i) => ({ drawn: hand(e, seed + i * 3), expected: e }));
			const q = drawingQuality(pairs, 'normal').score;
			expect(q, `${c} semilla ${seed}`).toBeGreaterThanOrEqual(QUALITY.perfect);
			const small = pairs.map((p) => ({ ...p, drawn: p.drawn.map((v) => ({ x: v.x * 0.6 + 5, y: v.y * 0.6 + 5 })) }));
			expect(Math.abs(drawingQuality(small, 'normal').score - q), c).toBeLessThanOrEqual(1);
			expect(drawingQuality(small, 'strict').score, c).toBeLessThan(QUALITY.fair);
		}
	expect(qualityLabel(95, true)).toBe('Perfecto');
	expect(qualityLabel(95, false)).toBe('Bien'); // con fallos o pistas, nunca «Perfecto»
	expect(qualityLabel(59, true)).toBe('Reconocible, pero flojo');
});

test('estricta: rechaza girado 30°, mitad de largo o corrido, con el motivo real', () => {
	for (const e of parseKanjiVG(JUU).map((d) => pathPoints(d))) {
		const why = (p: Pt[]) => {
			const v = matchStroke(p, e, 'strict');
			return v.ok ? 'ok' : v.reason;
		};
		expect(why(warp(e, 30, 1))).toBe('angle');
		expect(why(warp(e, 0, 0.5))).toBe('length');
		expect(why(resample(e, 24).map((p) => ({ x: p.x + 15, y: p.y + 15 })))).toBe('position');
		expect(why(resample(e, 24).reverse())).toBe('direction');
		expect(why(hand(e, 1))).toBe('ok');
	}
});
