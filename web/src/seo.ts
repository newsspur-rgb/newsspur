import { themaZuApi, type ApiThema } from './aufbereiten.js';
import type { VerarbeitetesThema } from './pipelineTypen.js';

// Für Suchmaschinen und geteilte Links: eine eigene, serverseitig gerenderte
// Seite pro Meldung (/meldung/:id) und eine Sitemap aller veröffentlichten
// Meldungen. Die App unter / bleibt unverändert und lädt weiter per JS.

export const SEITE = 'https://newsspur.de';
const MARKE = 'NEWSSPUR';
const LOGO = `${SEITE}/icons/icon-512.png`;

/** Themen-IDs sind 8-stellige Hex-Hashes (pipeline/src/util/hash.ts); großzügig, aber ohne Sonderzeichen. */
const ID_MUSTER = /^[A-Za-z0-9_-]{1,64}$/;

export function istGueltigeId(id: string): boolean {
  return ID_MUSTER.test(id);
}

export function meldungUrl(id: string): string {
  return `${SEITE}/meldung/${encodeURIComponent(id)}`;
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function esc(text: string): string {
  return text.replace(/[&<>"']/g, (z) => HTML_ESCAPES[z]);
}

/** JSON sicher in <script> einbetten: verhindert, dass "</script>" im Inhalt den Block beendet. */
function jsonImSkript(daten: unknown): string {
  return JSON.stringify(daten).replace(/[<\u2028\u2029]/g, (z) => '\\u' + z.charCodeAt(0).toString(16).padStart(4, '0'));
}

/** Kürzt auf maximal `max` Zeichen an einer Wortgrenze und hängt "…" an. */
export function kuerze(text: string, max: number): string {
  const sauber = text.replace(/\s+/g, ' ').trim();
  if (sauber.length <= max) return sauber;
  const schnitt = sauber.slice(0, max - 1);
  const wortende = schnitt.lastIndexOf(' ');
  return (wortende > max * 0.6 ? schnitt.slice(0, wortende) : schnitt).trimEnd() + '…';
}

function datumLesbar(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('de-DE', {
    timeZone: 'Europe/Berlin', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function strukturierteDaten(t: ApiThema, url: string, bild: string): object {
  return {
    '@context': 'https://schema.org',
    '@type': 'NewsArticle',
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    headline: kuerze(t.schlagzeile, 110),
    description: kuerze(t.zusammenfassung, 300),
    image: [bild],
    datePublished: t.aktualisiert,
    dateModified: t.aktualisiert,
    inLanguage: 'de-DE',
    author: { '@type': 'Organization', name: MARKE, url: SEITE },
    publisher: { '@type': 'NewsMediaOrganization', name: MARKE, url: SEITE, logo: { '@type': 'ImageObject', url: LOGO } },
    isBasedOn: t.quellen.map((q) => q.url),
  };
}

const STIL = `
  :root { --ink:#0B0B0B; --ink-2:#3B3B38; --ink-3:#74736E; --paper:#FFFFFF; --ground:#EEEDE8; --line:#0B0B0B; --line-soft:#DEDDD6; --red:#E11D0F; }
  @media (prefers-color-scheme: dark) { :root { --ink:#F2F1EC; --ink-2:#C9C8C2; --ink-3:#9A9993; --paper:#141414; --ground:#0B0B0B; --line:#F2F1EC; --line-soft:#2B2B29; } }
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
  body { margin: 0; background: var(--ground); color: var(--ink); font: 17px/1.6 'Hanken Grotesk', -apple-system, 'Segoe UI', sans-serif; }
  main { max-width: 680px; margin: 0 auto; background: var(--paper); min-height: 100vh; padding: 0 20px 48px; border-inline: 1px solid var(--line-soft); }
  header { padding: 18px 0 12px; border-bottom: 3px solid var(--line); display: flex; align-items: end; justify-content: space-between; gap: 12px; }
  .marke { font: 700 28px/1 'Oswald', 'Arial Narrow', sans-serif; letter-spacing: .02em; color: var(--ink); text-decoration: none; }
  .zur-app { font: 600 13px/1 'IBM Plex Mono', monospace; color: var(--red); text-decoration: none; text-transform: uppercase; letter-spacing: .08em; }
  h1 { font: 700 clamp(26px, 6vw, 36px)/1.15 'Oswald', 'Arial Narrow', sans-serif; margin: 24px 0 8px; }
  .meta { font: 13px/1.5 'IBM Plex Mono', monospace; color: var(--ink-3); text-transform: uppercase; letter-spacing: .06em; }
  h2 { font: 600 15px/1.3 'IBM Plex Mono', monospace; text-transform: uppercase; letter-spacing: .08em; margin: 32px 0 8px; padding-top: 12px; border-top: 1px solid var(--line-soft); }
  ul { padding-left: 20px; } li { margin: 6px 0; }
  .beleg { color: var(--ink-3); font-size: 14px; }
  a { color: inherit; text-decoration-color: var(--red); text-underline-offset: 3px; }
  .knopf { display: inline-block; margin-top: 32px; padding: 14px 20px; background: var(--red); color: #fff; font: 700 15px/1 'Oswald', sans-serif; letter-spacing: .06em; text-transform: uppercase; text-decoration: none; }
  footer { margin-top: 40px; font: 12px/1.6 'IBM Plex Mono', monospace; color: var(--ink-3); }
`;

const SCHRIFTEN =
  '<link rel="preconnect" href="https://fonts.googleapis.com" /><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />' +
  '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Oswald:wght@600;700&family=Hanken+Grotesk:wght@400;600&family=IBM+Plex+Mono:wght@400;600&display=swap" />';

/** Vollständige HTML-Seite einer Meldung. `bild` ist eine absolute URL für Vorschaubild und Suchergebnis. */
export function meldungHtml(t: ApiThema, bild: string): string {
  const url = meldungUrl(t.id);
  const titel = `${kuerze(t.schlagzeile, 70)} | ${MARKE}`;
  const beschreibung = kuerze(t.zusammenfassung, 160);
  const quellenNamen = t.quellen.map((q) => q.name).join(', ');

  const fakten = t.fakten.length
    ? `<h2>Belegte Fakten</h2><ul>${t.fakten
        .map((f) => `<li>${esc(f.text)}${f.belegtDurch.length ? ` <span class="beleg">– belegt durch ${esc(f.belegtDurch.join(', '))}</span>` : ''}</li>`)
        .join('')}</ul>`
    : '';
  const strittig = t.strittigePunkte.length
    ? `<h2>Noch strittig</h2><ul>${t.strittigePunkte.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`
    : '';
  const quellen = t.quellen.length
    ? `<h2>Quellen (${t.quellen.length})</h2><ul>${t.quellen
        .map((q) => `<li><a href="${esc(q.url)}" rel="noopener nofollow" target="_blank">${esc(q.name)}</a> <span class="beleg">· ${esc(q.typ)}</span></li>`)
        .join('')}</ul>`
    : '';

  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(titel)}</title>
<meta name="description" content="${esc(beschreibung)}" />
<link rel="canonical" href="${esc(url)}" />
<meta name="robots" content="index, follow, max-image-preview:large" />
<meta property="og:type" content="article" />
<meta property="og:site_name" content="${MARKE}" />
<meta property="og:locale" content="de_DE" />
<meta property="og:title" content="${esc(kuerze(t.schlagzeile, 95))}" />
<meta property="og:description" content="${esc(beschreibung)}" />
<meta property="og:url" content="${esc(url)}" />
<meta property="og:image" content="${esc(bild)}" />
<meta property="article:modified_time" content="${esc(t.aktualisiert)}" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="theme-color" content="#0B0B0B" />
<link rel="icon" href="/icons/icon-192.png" />
${SCHRIFTEN}
<style>${STIL}</style>
<script type="application/ld+json">${jsonImSkript(strukturierteDaten(t, url, bild))}</script>
</head>
<body>
<main>
  <header><a class="marke" href="/">${MARKE}</a><a class="zur-app" href="/#m=${encodeURIComponent(t.id)}">Zur App →</a></header>
  <article>
    <h1>${esc(t.schlagzeile)}</h1>
    <p class="meta">Stand ${esc(datumLesbar(t.aktualisiert))} · ${t.quellen.length} ${t.quellen.length === 1 ? 'Quelle' : 'Quellen'}${quellenNamen ? ` · ${esc(quellenNamen)}` : ''}</p>
    <p>${esc(t.zusammenfassung)}</p>
    ${fakten}
    ${strittig}
    ${quellen}
  </article>
  <a class="knopf" href="/">Alle aktuellen Meldungen</a>
  <footer>${MARKE} · Automatischer Nachrichten-Dienst · Meldungen aus mehreren Quellen zusammengefasst, Originale stets verlinkt · <a href="/datenschutz.html">Datenschutz</a></footer>
</main>
</body>
</html>`;
}

function nichtGefundenHtml(): string {
  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Meldung nicht gefunden | ${MARKE}</title><meta name="robots" content="noindex" /><style>${STIL}</style></head>
<body><main><header><a class="marke" href="/">${MARKE}</a></header><h1>Diese Meldung gibt es nicht mehr</h1>
<p>Sie wurde zurückgezogen oder ist zu alt. Die aktuellen Meldungen findest du auf der Startseite.</p>
<a class="knopf" href="/">Alle aktuellen Meldungen</a></main></body></html>`;
}

const HTML_KOPF = { 'Content-Type': 'text/html; charset=utf-8' };

/** GET /meldung/:id – eigene Seite einer veröffentlichten Meldung, sonst 404. */
export async function meldungSeite(db: D1Database, id: string): Promise<Response> {
  const nichtGefunden = () => new Response(nichtGefundenHtml(), { status: 404, headers: HTML_KOPF });
  if (!istGueltigeId(id)) return nichtGefunden();

  const [zeile, karte] = await Promise.all([
    db.prepare("SELECT daten FROM themen WHERE id = ? AND status = 'veroeffentlicht'").bind(id).first<{ daten: string }>(),
    db.prepare('SELECT 1 AS ja FROM karten WHERE thema_id = ?').bind(id).first<{ ja: number }>(),
  ]);
  if (!zeile) return nichtGefunden();

  const thema = themaZuApi(JSON.parse(zeile.daten) as VerarbeitetesThema);
  if (!thema) return nichtGefunden();

  // Eigene Sharepic-Karte als Vorschaubild statt fremder Pressefotos (Bildrechte).
  const bild = karte ? `${SEITE}/karte/${encodeURIComponent(id)}.png` : LOGO;
  return new Response(meldungHtml(thema, bild), {
    headers: { ...HTML_KOPF, 'Cache-Control': 'public, max-age=300' },
  });
}

/** GET /sitemap.xml – Startseite plus alle veröffentlichten Meldungen. */
export async function sitemapAntwort(db: D1Database): Promise<Response> {
  const zeilen = await db
    .prepare("SELECT id, aktualisiert FROM themen WHERE status = 'veroeffentlicht' ORDER BY aktualisiert DESC LIMIT 5000")
    .all<{ id: string; aktualisiert: string }>();
  const neueste = zeilen.results[0]?.aktualisiert;

  const eintrag = (loc: string, lastmod?: string) =>
    `<url><loc>${esc(loc)}</loc>${lastmod ? `<lastmod>${esc(lastmod)}</lastmod>` : ''}</url>`;
  const urls = [
    eintrag(`${SEITE}/`, neueste),
    ...zeilen.results.filter((z) => istGueltigeId(z.id)).map((z) => eintrag(meldungUrl(z.id), z.aktualisiert)),
  ];

  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>\n`;
  return new Response(xml, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=600' },
  });
}
