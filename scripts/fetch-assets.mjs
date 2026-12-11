#!/usr/bin/env node
/**
 * PRO DRIVE — baixa recursos gratuitos (somente CC0) e registra procedência e licença.
 * Uso: npm run assets   (requer Node 18+ e o comando `unzip`)
 * Nada é comprado; nenhuma conta é criada. Falhas são reportadas e o jogo usa fallbacks identificados.
 */
import { mkdir, writeFile, readdir, cp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'assets');
const TMP = path.join(os.tmpdir(), 'prodrive-assets');
const FORCE = process.argv.includes('--force'); // rebaixa tudo
const HEADERS = { 'User-Agent': 'ProDrive-AssetFetcher/0.1 (local development)' };

const KENNEY = [
  { slug: 'city-kit-roads', use: 'postes, semáforos, placas, cones' },
  { slug: 'city-kit-suburban', use: 'casas, cercas, árvores' },
  { slug: 'city-kit-commercial', use: 'prédios comerciais' },
  { slug: 'city-kit-industrial', use: 'galpões e indústria' },
  { slug: 'car-kit', use: 'carro inicial (temporário) e trânsito' },
  { slug: 'nature-kit', use: 'palmeiras, árvores, arbustos e pedras' },
];

const PH = 'https://api.polyhaven.com';
const TEXTURE_SLOTS = [
  { slot: 'asphalt', res: '2k', prefer: ['asphalt_02', 'asphalt_track', 'rough_asphalt'], kw: ['asphalt'] },
  { slot: 'sidewalk', res: '1k', prefer: ['concrete_pavement', 'patterned_concrete_pavers', 'concrete_floor_02'], kw: ['pavement', 'pavers', 'paving', 'concrete'] },
  { slot: 'grass', res: '1k', prefer: ['aerial_grass_rock', 'sparse_grass', 'leafy_grass'], kw: ['grass'] },
  { slot: 'dirt', res: '1k', prefer: ['brown_mud_leaves_01', 'dirt_floor', 'forrest_ground_01'], kw: ['dirt', 'mud', 'ground'] },
  { slot: 'gravel', res: '1k', prefer: ['gravel_floor', 'gravel_concrete', 'aerial_rocks_02'], kw: ['gravel'] },
  { slot: 'concrete', res: '1k', prefer: ['concrete_wall_008', 'concrete_floor_worn_001'], kw: ['concrete'] },
  { slot: 'roof', res: '1k', prefer: ['clay_roof_tiles', 'clay_roof_tiles_02', 'roof_tiles_14'], kw: ['clay_roof', 'roof_tiles', 'roof'] },
  { slot: 'plaster', res: '1k', prefer: ['painted_plaster_wall', 'white_plaster_02', 'beige_wall_001'], kw: ['plaster', 'stucco'] },
];
const HDRI_PREFER = ['kloofendal_48d_partly_cloudy_puresky', 'kloofendal_43d_clear_puresky', 'qwantani_noon_puresky', 'qwantani_afternoon_puresky'];

const manifest = { generatedAt: new Date().toISOString(), note: 'Somente recursos CC0. Ver ASSETS.md.', kenney: {}, textures: {}, hdri: null, failures: [] };

async function get(url) {
  const res = await fetch(url, { headers: HEADERS, redirect: 'follow' });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res;
}
async function download(url, file) {
  if (!FORCE && existsSync(file)) return;
  const res = await get(url);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, Buffer.from(await res.arrayBuffer()));
}
async function findDir(dir, names) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const p = path.join(dir, e.name);
    if (names.includes(e.name)) return p;
    const r = await findDir(p, names);
    if (r) return r;
  }
  return null;
}
async function listFiles(dir, base = dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(p, base)));
    else out.push(path.relative(base, p));
  }
  return out;
}

async function fetchKenney({ slug, use }) {
  const page = `https://kenney.nl/assets/${slug}`;
  // Fluxo oficial do site ("Continue without donating"): pede um link assinado e temporário.
  const html = await (await get(page)).text();
  const id = html.match(/data-download-id="([0-9a-f]+)"/i)?.[1] ?? Buffer.from(`assets/${slug}`).toString('hex');
  const link = await (await get(`https://kenney.nl/download-link/${id}`)).json();
  if (!link?.url) throw new Error(`link de download indisponível para ${page}`);
  const zipUrl = link.url;
  const work = path.join(TMP, slug);
  await rm(work, { recursive: true, force: true });
  const zip = path.join(work, 'pack.zip');
  await download(zipUrl, zip);
  execFileSync('unzip', ['-q', '-o', zip, '-d', path.join(work, 'x')]);
  const src = await findDir(path.join(work, 'x'), ['GLB format', 'glb']);
  if (!src) throw new Error(`pasta GLB não encontrada no pacote ${slug}`);
  const dest = path.join(OUT, 'kenney', slug);
  await rm(dest, { recursive: true, force: true });
  await cp(src, dest, { recursive: true });
  for (const lic of ['License.txt', 'license.txt', 'LICENSE.txt']) {
    const l = path.join(work, 'x', lic);
    if (existsSync(l)) await cp(l, path.join(dest, 'License.txt'));
  }
  const files = (await listFiles(dest)).filter((f) => f.endsWith('.glb'));
  manifest.kenney[slug] = { source: page, download: zipUrl, author: 'Kenney (www.kenney.nl)', license: 'CC0 1.0 Universal', use, path: `assets/kenney/${slug}/`, models: files.map((f) => f.replace(/\\/g, '/')) };
  console.log(`✓ Kenney ${slug}: ${files.length} modelos GLB`);
}

function pickAsset(list, prefer, kw, used) {
  for (const id of prefer) if (list[id] && !used.has(id)) return id;
  const ids = Object.keys(list)
    .filter((id) => !used.has(id) && kw.some((k) => id.includes(k)))
    .sort((a, b) => (list[b].download_count || 0) - (list[a].download_count || 0));
  return ids[0] || null;
}

async function fetchTextures() {
  const list = await (await get(`${PH}/assets?t=textures`)).json();
  const used = new Set();
  for (const s of TEXTURE_SLOTS) {
    try {
      const id = pickAsset(list, s.prefer, s.kw, used);
      if (!id) throw new Error(`nenhuma textura para ${s.slot}`);
      used.add(id);
      const files = await (await get(`${PH}/files/${id}`)).json();
      const maps = { diff: 'Diffuse', nor: 'nor_gl', rough: 'Rough', ao: 'AO' };
      const saved = {};
      for (const [k, key] of Object.entries(maps)) {
        const entry = files[key]?.[s.res]?.jpg || files[key]?.['1k']?.jpg;
        if (!entry) continue;
        const f = path.join(OUT, 'textures', s.slot, `${k}.jpg`);
        await download(entry.url, f);
        saved[k] = `assets/textures/${s.slot}/${k}.jpg`;
      }
      if (!saved.diff) throw new Error(`textura ${id} sem mapa difuso`);
      manifest.textures[s.slot] = { id, name: list[id].name, source: `https://polyhaven.com/a/${id}`, authors: Object.keys(list[id].authors || {}), license: 'CC0 1.0 Universal', resolution: s.res, maps: saved };
      console.log(`✓ Poly Haven textura ${s.slot}: ${id}`);
    } catch (e) {
      manifest.failures.push(`textura ${s.slot}: ${e.message}`);
      console.warn(`✗ textura ${s.slot}: ${e.message}`);
    }
  }
}

async function fetchHdri() {
  const list = await (await get(`${PH}/assets?t=hdris`)).json();
  const id = pickAsset(list, HDRI_PREFER, ['puresky', 'sky'], new Set());
  if (!id) throw new Error('nenhum HDRI encontrado');
  const files = await (await get(`${PH}/files/${id}`)).json();
  const out = {};
  for (const res of ['1k', '2k']) {
    const e = files.hdri?.[res]?.hdr;
    if (!e) continue;
    await download(e.url, path.join(OUT, 'hdri', `sky_${res}.hdr`));
    out[res] = `assets/hdri/sky_${res}.hdr`;
  }
  manifest.hdri = { id, name: list[id].name, source: `https://polyhaven.com/a/${id}`, authors: Object.keys(list[id].authors || {}), license: 'CC0 1.0 Universal', files: out };
  console.log(`✓ Poly Haven HDRI: ${id}`);
}

function credits() {
  const lines = ['# Créditos e licenças de assets — PRO DRIVE', '', `Gerado em ${manifest.generatedAt} por scripts/fetch-assets.mjs. Somente CC0.`, ''];
  for (const [k, v] of Object.entries(manifest.kenney)) lines.push(`- **${k}** — ${v.author} — ${v.license} — ${v.source} — uso: ${v.use}`);
  for (const [k, v] of Object.entries(manifest.textures)) lines.push(`- **textura ${k}**: ${v.name} — ${v.authors.join(', ')} — ${v.license} — ${v.source}`);
  if (manifest.hdri) lines.push(`- **HDRI**: ${manifest.hdri.name} — ${manifest.hdri.authors.join(', ')} — ${manifest.hdri.license} — ${manifest.hdri.source}`);
  if (manifest.failures.length) lines.push('', '## Falhas', ...manifest.failures.map((f) => `- ${f}`));
  return lines.join('\n') + '\n';
}

await mkdir(OUT, { recursive: true });
for (const k of KENNEY) {
  try { await fetchKenney(k); } catch (e) { manifest.failures.push(`kenney ${k.slug}: ${e.message}`); console.warn(`✗ ${k.slug}: ${e.message}`); }
}
try { await fetchTextures(); } catch (e) { manifest.failures.push(`texturas: ${e.message}`); console.warn(`✗ texturas: ${e.message}`); }
try { await fetchHdri(); } catch (e) { manifest.failures.push(`hdri: ${e.message}`); console.warn(`✗ hdri: ${e.message}`); }
await writeFile(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2));
await writeFile(path.join(ROOT, 'ASSETS.md'), credits());
console.log(`\nManifesto: public/assets/manifest.json — falhas: ${manifest.failures.length}`);
