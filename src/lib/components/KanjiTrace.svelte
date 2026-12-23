<script lang="ts">
	// Trazar un kanji con el dedo/ratón, trazo a trazo, con corrección local contra KanjiVG.
	// Modos: «guiado» (silueta de fondo) o «de memoria». Un trazo correcto se sustituye por su forma limpia; tras 2 fallos
	// en el mismo trazo se muestra la pista animada. Ver docs/kanji-writing.md.
	import { onMount } from 'svelte';
	import { bestMatch, drawingQuality, fitFrame, FLAW_ES, matchStroke, NOTE_ES, parseKanjiVG, pathPoints, QUALITY, qualityLabel, REASON_ES, toTemplate, type Pt, type Quality, type Strictness } from '../strokes.ts';
	import { prefs } from '../client/state.svelte.ts';
	import { toast } from '../client/toast.svelte.ts';

	let {
		char,
		guided = true,
		size = 280,
		keepMistakes = false,
		onfinish
	}: {
		char: string;
		guided?: boolean;
		size?: number;
		/** Repasos: «Otra vez» borra el dibujo, pero no los fallos ni las pistas. */
		keepMistakes?: boolean;
		/** Al completar todos los trazos: trazos fallados, trazos con pista pedida y calidad del dibujo (0-100). */
		onfinish?: (r: { mistakes: number; hints: number; strokes: number; quality: number }) => void;
	} = $props();

	let paths: string[] = $state([]);
	let expected: Pt[][] = [];
	let doneCount = $state(0);
	let mistakes = $state(0);
	let failsHere = $state(0);
	let msg = $state('');
	let bad = $state(false);
	let hint = $state(false);
	let error = $state('');
	let drawing: Pt[] = $state([]);
	let svg: SVGSVGElement | undefined = $state();
	let finished = $state(false);
	/** Trazos ya aceptados (lo dibujado y su plantilla): fijan tu escala y posición. */
	let accepted: { drawn: Pt[]; expected: Pt[] }[] = [];
	/** Trazos en los que se pidió la pista (una vez cada uno). */
	let hinted: number[] = $state([]);
	/** Al terminar: la nota y tu dibujo, llevado al marco de la plantilla para verlo encima. */
	let quality: Quality | null = $state(null);
	let mine: Pt[][] = $state([]);
	/** El trazo que más conviene mejorar (ninguno si todos están bien). */
	const worst = $derived.by(() => {
		if (!quality) return -1;
		const scores = quality.strokes.map((q) => q.score);
		const min = Math.min(...scores);
		return min < QUALITY.perfect ? scores.indexOf(min) : -1;
	});
	const tally = $derived(
		[mistakes && `${mistakes} fallo${mistakes === 1 ? '' : 's'}`, hinted.length && `${hinted.length} pista${hinted.length === 1 ? '' : 's'}`].filter(Boolean).join(' y ')
	);
	const level: Strictness = $derived(prefs.writingStrictness);

	const LEVELS: { id: Strictness; label: string; title: string }[] = [
		{ id: 'relaxed', label: 'Relajada', title: 'Forma aproximada; cuentan la dirección y el orden' },
		{ id: 'normal', label: 'Normal', title: 'Se adapta a tu tamaño y posición; desvíos leves no cuentan (recomendada)' },
		{ id: 'strict', label: 'Estricta', title: 'Cada trazo en su sitio exacto de la plantilla' }
	];
	/** Mismo ajuste que en Ajustes (`writingStrictness`): vale desde el siguiente trazo y queda guardado. */
	async function setLevel(id: Strictness) {
		if (id === level) return;
		const prev = level;
		prefs.writingStrictness = id;
		try {
			const res = await fetch('/api/settings', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ writingStrictness: id })
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
		} catch {
			prefs.writingStrictness = prev;
			toast.error('No se pudo guardar la exigencia.');
		}
	}

	async function load() {
		error = '';
		try {
			const res = await fetch(`/api/kanjivg/${encodeURIComponent(char)}`);
			if (!res.ok) throw new Error('Sin datos de trazos para este carácter.');
			paths = parseKanjiVG(await res.text());
			expected = paths.map((d) => pathPoints(d));
			reset(true);
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		}
	}

	export function reset(all = !keepMistakes) {
		accepted = [];
		doneCount = 0;
		if (all) {
			mistakes = 0;
			hinted = [];
		}
		quality = null;
		mine = [];
		failsHere = 0;
		msg = '';
		hint = false;
		finished = false;
		drawing = [];
	}

	function askHint() {
		hint = true;
		if (!hinted.includes(doneCount)) hinted = [...hinted, doneCount];
	}

	function toBox(e: PointerEvent): Pt {
		const r = svg!.getBoundingClientRect();
		return { x: ((e.clientX - r.left) / r.width) * 109, y: ((e.clientY - r.top) / r.height) * 109 };
	}

	function down(e: PointerEvent) {
		if (finished || !paths.length) return;
		svg?.setPointerCapture(e.pointerId);
		drawing = [toBox(e)];
		bad = false;
	}
	function move(e: PointerEvent) {
		if (!drawing.length) return;
		const p = toBox(e);
		const last = drawing[drawing.length - 1];
		if (Math.hypot(p.x - last.x, p.y - last.y) > 0.8) drawing = [...drawing, p];
	}
	function up() {
		if (!drawing.length) return;
		const raw = drawing;
		drawing = [];
		// Fuera de «estricta», se compara en la escala y posición de tu propio dibujo (ajustadas con lo ya aceptado).
		const stroke = level === 'strict' ? raw : toTemplate(raw, fitFrame(accepted));
		const v = matchStroke(stroke, expected[doneCount], level);
		const later = bestMatch(stroke, expected.slice(doneCount + 1));
		// Aceptado «por desplazado», pero en realidad coincide con un trazo posterior (二, 三…): es un error de orden.
		if (v.ok && !(v.note === 'shifted' && later >= 0)) {
			accepted = [...accepted, { drawn: raw, expected: expected[doneCount] }];
			doneCount++;
			failsHere = 0;
			hint = false;
			msg = v.note ? NOTE_ES[v.note] : '';
			if (doneCount === paths.length) {
				finished = true;
				msg = '';
				const q = drawingQuality(accepted, level);
				quality = q;
				mine = accepted.map((p) => toTemplate(p.drawn, q.frame));
				onfinish?.({ mistakes, hints: hinted.length, strokes: paths.length, quality: q.score });
			}
			return;
		}
		mistakes++;
		failsHere++;
		msg = REASON_ES[later >= 0 ? 'order' : v.ok ? 'position' : v.reason];
		bad = true;
		setTimeout(() => (bad = false), 450);
		if (failsHere >= 2) hint = true;
	}

	onMount(load);
	const toD = (pts: Pt[]) => (pts.length ? `M${pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('L')}` : '');
</script>

<div class="trace">
	{#if error}
		<p class="small dim">{error}</p>
	{:else}
		<svg
			bind:this={svg}
			viewBox="0 0 109 109"
			width={size}
			height={size}
			class:bad
			role="img"
			aria-label="Lienzo para trazar {char}"
			onpointerdown={down}
			onpointermove={move}
			onpointerup={up}
			onpointercancel={up}
		>
			<!-- Cuadrícula de práctica (cruz punteada) -->
			<line x1="54.5" y1="0" x2="54.5" y2="109" class="grid" />
			<line x1="0" y1="54.5" x2="109" y2="54.5" class="grid" />
			{#if guided && !quality}
				{#each paths as d, i (i)}<path {d} class="ghost" />{/each}
			{/if}
			{#if quality}
				<!-- Terminado: el modelo debajo y tu dibujo encima, con el trazo por mejorar resaltado. -->
				{#each paths as d, i (i)}<path {d} class="model" />{/each}
				{#each mine as pts, i (i)}<path d={toD(pts)} class="mine" class:worst={i === worst} />{/each}
			{:else}
				{#each paths.slice(0, doneCount) as d, i (i)}<path {d} class="done" />{/each}
			{/if}
			{#if hint && paths[doneCount]}
				{#key failsHere}<path d={paths[doneCount]} class="hint" pathLength="1" />{/key}
			{/if}
			{#if drawing.length}<path d={toD(drawing)} class="ink" />{/if}
		</svg>
		<div class="row small status">
			<span>{doneCount} / {paths.length} trazos</span>
			{#if msg}<span class="warn-text">{msg}</span>{/if}
			<span class="grow"></span>
			{#if !finished && doneCount < paths.length}
				<button class="small tool" onclick={askHint} title="Ver cómo va el siguiente trazo (cuenta como pista)">💡 Pista</button>
			{/if}
			<button class="small tool" onclick={() => reset()} title={keepMistakes ? 'Borrar el dibujo (los fallos se mantienen)' : 'Borrar y empezar de nuevo'}>↺ Otra vez</button>
		</div>
		{#if quality}
			<div class="quality small" role="status">
				<strong class:ok-text={quality.score >= QUALITY.good} class:warn-text={quality.score < QUALITY.fair}>
					{qualityLabel(quality.score, !tally)} · {quality.score} %
				</strong>
				{#if tally}<span>Con {tally}.</span>{/if}
				{#if worst >= 0}<span>A mejorar: trazo {worst + 1}, {FLAW_ES[quality.strokes[worst].flaw]}.</span>{/if}
				<span class="dim">Tu dibujo, sobre el modelo en gris.</span>
			</div>
		{/if}
		<div class="levels small" role="radiogroup" aria-label="Exigencia al corregir">
			<span class="dim">Exigencia</span>
			<div class="seg">
				{#each LEVELS as l (l.id)}
					<button role="radio" aria-checked={level === l.id} class:on={level === l.id} title={l.title} onclick={() => setLevel(l.id)}>{l.label}</button>
				{/each}
			</div>
		</div>
	{/if}
</div>

<style>
	.trace {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.4rem;
	}
	svg {
		touch-action: none;
		background: var(--bg-2);
		border: 1px solid var(--line);
		border-radius: var(--radius);
		cursor: crosshair;
		max-width: 100%;
		height: auto;
	}
	svg.bad {
		animation: shake 0.4s;
		border-color: var(--bad);
	}
	.grid {
		stroke: var(--line);
		stroke-width: 0.5;
		stroke-dasharray: 2 2;
	}
	path {
		fill: none;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	.ghost {
		stroke: var(--text-3);
		opacity: 0.25;
		stroke-width: 3;
	}
	.done {
		stroke: var(--text);
		stroke-width: 3.5;
	}
	.model {
		stroke: var(--text-3);
		opacity: 0.45;
		stroke-width: 5;
	}
	.mine {
		stroke: var(--text);
		stroke-width: 2.2;
	}
	.mine.worst {
		stroke: var(--warn);
	}
	.quality {
		width: 100%;
		max-width: 340px;
		display: flex;
		flex-wrap: wrap;
		gap: 0.1rem 0.5rem;
	}
	.quality strong {
		width: 100%;
		font-size: 1rem;
	}
	.ink {
		stroke: var(--accent);
		stroke-width: 3.5;
	}
	.hint {
		stroke: var(--info);
		stroke-width: 3.5;
		stroke-dasharray: 1;
		stroke-dashoffset: 1;
		animation: draw 1s ease forwards;
	}
	.status {
		width: 100%;
		max-width: 340px;
		align-items: center;
	}
	.grow {
		flex: 1;
	}
	/* Botones de verdad (no «ghost»): con borde y fondo, fáciles de ver y de tocar. */
	.tool {
		border: 1px solid var(--line);
		background: var(--bg-3);
		color: var(--text);
		padding: 0.35rem 0.75rem;
		min-height: 2.2rem;
	}
	.tool:hover {
		border-color: var(--text-3);
	}
	.levels {
		width: 100%;
		max-width: 340px;
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}
	/* Control segmentado: las tres opciones a la vista, la activa rellena. */
	.seg {
		display: flex;
		flex: 1;
		border: 1px solid var(--line);
		border-radius: var(--radius);
		overflow: hidden;
	}
	.seg button {
		flex: 1;
		border: none;
		border-radius: 0;
		background: var(--bg-2);
		color: var(--text-2);
		padding: 0.3rem 0.4rem;
		min-height: 2rem;
		font-size: 0.82rem;
	}
	.seg button + button {
		border-left: 1px solid var(--line);
	}
	.seg button.on {
		background: var(--accent);
		color: #fff;
		font-weight: 600;
	}
	.warn-text {
		color: var(--warn);
	}
	.ok-text {
		color: var(--ok);
	}
	@keyframes draw {
		to {
			stroke-dashoffset: 0;
		}
	}
	@keyframes shake {
		25% {
			transform: translateX(-4px);
		}
		75% {
			transform: translateX(4px);
		}
	}
</style>
