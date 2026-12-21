<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { theme } from './theme';

const canvas = ref<HTMLCanvasElement>();
const spot = ref<HTMLElement>();
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const pointer = { x: -999, y: -999 };
let context: CanvasRenderingContext2D | null = null;
let particles: { x: number; y: number; vx: number; vy: number; radius: number }[] = [];
let color = '';
let width = 0;
let height = 0;
let frame = 0;
let tilted: HTMLElement | null = null;

function updateColor() {
	color = getComputedStyle(document.documentElement).getPropertyValue('--particle');
}

function resize() {
	if (!canvas.value || !context || motion.matches) return;
	width = window.innerWidth;
	height = window.innerHeight;
	const scale = Math.min(window.devicePixelRatio || 1, 2);
	canvas.value.width = width * scale;
	canvas.value.height = height * scale;
	context.setTransform(scale, 0, 0, scale, 0, 0);
	particles = Array.from({ length: Math.min(110, Math.round(width * height / 16000)) }, () => ({
		x: Math.random() * width,
		y: Math.random() * height,
		vx: (Math.random() - 0.5) * 0.25,
		vy: (Math.random() - 0.5) * 0.25,
		radius: Math.random() * 1.4 + 0.4,
	}));
}

function draw() {
	frame = 0;
	if (!context || motion.matches || document.hidden) return;
	const opacity = theme.value === 'neon' ? 1 : theme.value === 'light' ? 0.55 : 0.45;
	context.clearRect(0, 0, width, height);
	context.fillStyle = `rgba(${color},${0.55 * opacity})`;
	for (const particle of particles) {
		const dx = pointer.x - particle.x;
		const dy = pointer.y - particle.y;
		const nearPointer = dx * dx + dy * dy < 160 ** 2;
		particle.x += particle.vx - (nearPointer ? dx * 0.004 : 0);
		particle.y += particle.vy - (nearPointer ? dy * 0.004 : 0);
		if (particle.x < 0 || particle.x > width) {
			particle.x = Math.max(0, Math.min(width, particle.x));
			particle.vx *= -1;
		}
		if (particle.y < 0 || particle.y > height) {
			particle.y = Math.max(0, Math.min(height, particle.y));
			particle.vy *= -1;
		}
		context.beginPath();
		context.arc(particle.x, particle.y, particle.radius, 0, Math.PI * 2);
		context.fill();
	}
	for (const [index, first] of particles.entries()) {
		for (let next = index + 1; next < particles.length; next++) {
			const second = particles[next];
			const distance = (first.x - second.x) ** 2 + (first.y - second.y) ** 2;
			if (distance >= 120 ** 2) continue;
			context.strokeStyle = `rgba(${color},${(1 - Math.sqrt(distance) / 120) * 0.16 * opacity})`;
			context.beginPath();
			context.moveTo(first.x, first.y);
			context.lineTo(second.x, second.y);
			context.stroke();
		}
	}
	frame = requestAnimationFrame(draw);
}

function clearTilt() {
	tilted?.style.removeProperty('--tilt-x');
	tilted?.style.removeProperty('--tilt-y');
	tilted?.classList.remove('is-tilted');
	tilted = null;
}

function resetPointer() {
	pointer.x = pointer.y = -999;
	spot.value?.style.removeProperty('--mx');
	spot.value?.style.removeProperty('--my');
	clearTilt();
}

function followPointer(event: PointerEvent) {
	if (motion.matches || event.pointerType === 'touch') return;
	pointer.x = event.clientX;
	pointer.y = event.clientY;
	spot.value?.style.setProperty('--mx', `${pointer.x}px`);
	spot.value?.style.setProperty('--my', `${pointer.y}px`);
	const card = event.target instanceof Element ? event.target.closest<HTMLElement>('.content .tilt') : null;
	if (tilted !== card) clearTilt();
	if (!card) return;
	tilted = card;
	const bounds = card.getBoundingClientRect();
	card.style.setProperty('--tilt-x', `${(0.5 - (pointer.y - bounds.top) / bounds.height) * 4}deg`);
	card.style.setProperty('--tilt-y', `${((pointer.x - bounds.left) / bounds.width - 0.5) * 5}deg`);
	card.classList.add('is-tilted');
}

function syncAnimation() {
	cancelAnimationFrame(frame);
	frame = 0;
	if (motion.matches || document.hidden) {
		resetPointer();
		return;
	}
	resize();
	if (context) frame = requestAnimationFrame(draw);
}

watch(theme, updateColor);
onMounted(() => {
	context = canvas.value?.getContext('2d') ?? null;
	updateColor();
	syncAnimation();
	window.addEventListener('resize', resize);
	window.addEventListener('pointermove', followPointer, { passive: true });
	document.documentElement.addEventListener('pointerleave', resetPointer);
	document.addEventListener('visibilitychange', syncAnimation);
	motion.addEventListener('change', syncAnimation);
});
onUnmounted(() => {
	cancelAnimationFrame(frame);
	resetPointer();
	window.removeEventListener('resize', resize);
	window.removeEventListener('pointermove', followPointer);
	document.documentElement.removeEventListener('pointerleave', resetPointer);
	document.removeEventListener('visibilitychange', syncAnimation);
	motion.removeEventListener('change', syncAnimation);
});
</script>

<template>
	<div class="workspace-backdrop" aria-hidden="true">
		<div class="workspace-aurora"></div>
		<div class="workspace-grid"></div>
		<canvas ref="canvas"></canvas>
		<div ref="spot" class="workspace-spot"></div>
	</div>
</template>
