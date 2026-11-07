import { describe, it, expect, vi } from 'vitest';
import worker from '../src/index.js';
import { esc, kuerze, istGueltigeId } from '../src/seo.js';
import type { VerarbeitetesThema } from '../src/pipelineTypen.js';

function thema(overrides: Partial<VerarbeitetesThema['zusammenfassung']> = {}): VerarbeitetesThema {
  return {
    status: 'veroeffentlicht',
    thema: {
      id: 'a1b2c3d4',
      aktualisiert: '2026-11-07T08:00:00.000Z',
      artikel: [
        { id: 'x', quelle: { id: 'q1', name: 'Tagesschau', typ: 'oeffentlich-rechtlich' }, url: 'https://tagesschau.de/a' },
        { id: 'y', quelle: { id: 'q2', name: 'Zeit Online', typ: 'zeitung' }, url: 'https://zeit.de/b' },
      ],
    },
    zusammenfassung: {
      schlagzeile: 'Stichwahl in Brasilien <script>alert(1)</script>',
      zusammenfassung: 'In Brasilien findet die Stichwahl statt. "Zitat" & mehr.',
      kategorieWerte: { deutschland: 0, tuerkei: 0, nahost: 0 },
      wichtigkeit: 3,
      fakten: [{ text: 'Die Wahl ist am Sonntag.', belegtDurch: ['q1', 'q2'] }],
      strittigePunkte: ['Wahlbeteiligung unklar'],
      sicherheit: 'hoch',
      ...overrides,
    },
  };
}

/** D1-Attrappe: beantwortet Abfragen anhand von Stichworten im SQL. */
function mockeDb(opts: { themaZeile?: { daten: string } | null; karte?: boolean; liste?: { id: string; aktualisiert: string }[] }) {
  const gebunden: unknown[][] = [];
  const db = {
    prepare: vi.fn((sql: string) => {
      const ergebnis = {
        first: vi.fn(async () => {
          if (sql.includes('FROM karten')) return opts.karte ? { ja: 1 } : null;
          if (sql.includes('FROM themen')) return opts.themaZeile ?? null;
          return null;
        }),
        all: vi.fn(async () => ({ results: opts.liste ?? [] })),
      };
      return { ...ergebnis, bind: vi.fn((...args: unknown[]) => { gebunden.push(args); return ergebnis; }) };
    }),
  } as any;
  return { db, gebunden };
}

const env = (db: any) => ({ DB: db, ASSETS: {} as any });

describe('Worker /meldung/:id', () => {
  it('rendert eine indexierbare Seite mit Titel, Canonical, OG-Tags und NewsArticle-Daten', async () => {
    const { db, gebunden } = mockeDb({ themaZeile: { daten: JSON.stringify(thema()) }, karte: true });
    const res = await worker.fetch(new Request('https://newsspur.de/meldung/a1b2c3d4'), env(db));
    const html = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    expect(gebunden[0]).toEqual(['a1b2c3d4']);
    expect(html).toContain('<link rel="canonical" href="https://newsspur.de/meldung/a1b2c3d4" />');
    expect(html).toContain('<meta property="og:image" content="https://newsspur.de/karte/a1b2c3d4.png" />');
    expect(html).toContain('"@type":"NewsArticle"');
    expect(html).toContain('href="https://tagesschau.de/a"');
    expect(html).toContain('belegt durch Tagesschau, Zeit Online');
    expect(html).toContain('Wahlbeteiligung unklar');
  });

  it('escaped Inhalte, sodass kein fremdes HTML/Skript in die Seite gelangt', async () => {
    const { db } = mockeDb({ themaZeile: { daten: JSON.stringify(thema()) } });
    const html = await (await worker.fetch(new Request('https://newsspur.de/meldung/a1b2c3d4'), env(db))).text();

    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    // Im JSON-LD-Block darf kein "</script>" aus dem Inhalt stehen
    const jsonLd = html.split('<script type="application/ld+json">')[1].split('</script>')[0];
    expect(jsonLd).not.toContain('<');
    expect(JSON.parse(jsonLd).headline).toContain('Stichwahl');
  });

  it('nutzt das Logo als Vorschaubild, wenn keine Sharepic-Karte existiert', async () => {
    const { db } = mockeDb({ themaZeile: { daten: JSON.stringify(thema()) }, karte: false });
    const html = await (await worker.fetch(new Request('https://newsspur.de/meldung/a1b2c3d4'), env(db))).text();
    expect(html).toContain('<meta property="og:image" content="https://newsspur.de/icons/icon-512.png" />');
  });

  it('liefert 404 mit noindex für unbekannte Meldungen', async () => {
    const { db } = mockeDb({ themaZeile: null });
    const res = await worker.fetch(new Request('https://newsspur.de/meldung/ffffffff'), env(db));
    expect(res.status).toBe(404);
    expect(await res.text()).toContain('noindex');
  });

  it('fragt die Datenbank bei ungültigen oder kaputt kodierten IDs gar nicht erst', async () => {
    for (const pfad of ['/meldung/%E0%A4%A', '/meldung/abc%22onload', '/meldung/' + 'a'.repeat(65)]) {
      const { db } = mockeDb({ themaZeile: { daten: JSON.stringify(thema()) } });
      const res = await worker.fetch(new Request('https://newsspur.de' + pfad), env(db));
      expect(res.status).toBe(404);
      expect(db.prepare).not.toHaveBeenCalled();
    }
  });
});

describe('Worker /sitemap.xml', () => {
  it('listet Startseite und alle veröffentlichten Meldungen mit lastmod', async () => {
    const { db } = mockeDb({
      liste: [
        { id: 'a1b2c3d4', aktualisiert: '2026-11-07T08:00:00.000Z' },
        { id: 'bad<id>', aktualisiert: '2026-11-06T08:00:00.000Z' },
      ],
    });
    const res = await worker.fetch(new Request('https://newsspur.de/sitemap.xml'), env(db));
    const xml = await res.text();

    expect(res.headers.get('Content-Type')).toContain('application/xml');
    expect(xml).toContain('<loc>https://newsspur.de/</loc><lastmod>2026-11-07T08:00:00.000Z</lastmod>');
    expect(xml).toContain('<loc>https://newsspur.de/meldung/a1b2c3d4</loc>');
    expect(xml).not.toContain('bad');
  });
});

describe('Hilfsfunktionen', () => {
  it('esc ersetzt alle HTML-Sonderzeichen', () => {
    expect(esc(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
  it('kuerze schneidet an Wortgrenzen und lässt kurze Texte unverändert', () => {
    expect(kuerze('kurz', 10)).toBe('kurz');
    expect(kuerze('eins zwei drei vier fünf', 15)).toBe('eins zwei drei…');
    expect(kuerze('eins zwei drei vier fünf', 15).length).toBeLessThanOrEqual(15);
  });
  it('istGueltigeId akzeptiert Hash-IDs und lehnt Sonderzeichen ab', () => {
    expect(istGueltigeId('a1b2c3d4')).toBe(true);
    expect(istGueltigeId('a/b')).toBe(false);
    expect(istGueltigeId('')).toBe(false);
  });
});
