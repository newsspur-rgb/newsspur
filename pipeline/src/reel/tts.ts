import { spawn, type ChildProcess } from 'node:child_process';
import { writeFile } from 'node:fs/promises';

type SpawnFn = (command: string, args: string[]) => ChildProcess;
type FetchFn = typeof fetch;

export interface TtsClient {
  /** Erzeugt aus Text eine WAV-Datei am angegebenen Pfad. */
  erzeugen(text: string, ausgabePfad: string): Promise<void>;
}

/** Duenner Wrapper um `python3 -m piper` (piper-tts-Paket) - lokale, kostenlose Text-zu-Sprache. */
export function erstelleTtsClient(modelPfad: string, spawnImpl: SpawnFn = spawn): TtsClient {
  return {
    erzeugen(text, ausgabePfad) {
      return new Promise((resolve, reject) => {
        const prozess = spawnImpl('python3', ['-m', 'piper', '--model', modelPfad, '--output_file', ausgabePfad]);
        let stderr = '';
        prozess.stderr?.on('data', (chunk) => {
          stderr += chunk.toString();
        });
        prozess.on('error', reject);
        prozess.on('close', (code) => {
          if (code === 0) resolve();
          else reject(new Error(`piper beendete sich mit Code ${code}: ${stderr}`));
        });
        prozess.stdin?.write(text);
        prozess.stdin?.end();
      });
    },
  };
}

export interface AzureTtsOptionen {
  /** Schluessel der Azure-Speech-Ressource (Secret AZURE_SPEECH_KEY). */
  schluessel: string;
  /** Azure-Region der Ressource, z.B. "germanywestcentral" oder "westeurope". */
  region: string;
  /** Neural-Stimme; Standard: ruhige, tiefe maennliche Erzaehlstimme. */
  stimme?: string;
  /** Sprechtempo relativ zur Normalgeschwindigkeit, z.B. "-6%" fuer ruhigeres Erzaehlen. */
  tempo?: string;
}

export const AZURE_STANDARD_STIMME = 'de-DE-ConradNeural';
const AZURE_STANDARD_TEMPO = '-6%';
/** Kurze Pause nach der Schlagzeile, damit sie wie ein Einstieg wirkt. */
const PAUSE_NACH_ERSTEM_SATZ = '400ms';

const XML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
function xmlEscape(text: string): string {
  return text.replace(/[&<>"']/g, (z) => XML_ESCAPES[z]);
}

/** Nur Werte zulassen, die Azure in SSML-Attributen erwartet - verhindert SSML-Injection ueber die Konfiguration. */
const STIMMEN_MUSTER = /^[a-z]{2,3}-[A-Z]{2}-[A-Za-z0-9]+Neural$/;
const TEMPO_MUSTER = /^[+-]?\d{1,2}%$/;
const REGION_MUSTER = /^[a-z0-9]+$/;

export function ssmlErstellen(text: string, stimme: string, tempo: string): string {
  const saetze = text.split(/(?<=[.!?])\s+/).filter(Boolean).map(xmlEscape);
  const koerper = saetze.length > 1
    ? `${saetze[0]}<break time="${PAUSE_NACH_ERSTEM_SATZ}"/>${saetze.slice(1).join(' ')}`
    : saetze.join(' ');
  return (
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="de-DE">` +
    `<voice name="${stimme}"><prosody rate="${tempo}">${koerper}</prosody></voice></speak>`
  );
}

/**
 * Microsoft Azure Neural TTS (offizielle REST-Schnittstelle). Deutlich fluessiger als Piper;
 * das kostenlose Kontingent (F0) reicht fuer ein Reel pro Tag bei weitem.
 */
export function erstelleAzureTtsClient(optionen: AzureTtsOptionen, fetchImpl: FetchFn = fetch): TtsClient {
  const stimme = optionen.stimme ?? AZURE_STANDARD_STIMME;
  const tempo = optionen.tempo ?? AZURE_STANDARD_TEMPO;
  if (!REGION_MUSTER.test(optionen.region)) throw new Error(`Ungueltige Azure-Region: ${optionen.region}`);
  if (!STIMMEN_MUSTER.test(stimme)) throw new Error(`Ungueltiger Stimmenname: ${stimme}`);
  if (!TEMPO_MUSTER.test(tempo)) throw new Error(`Ungueltiges Sprechtempo: ${tempo}`);
  const url = `https://${optionen.region}.tts.speech.microsoft.com/cognitiveservices/v1`;

  return {
    async erzeugen(text, ausgabePfad) {
      const antwort = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Ocp-Apim-Subscription-Key': optionen.schluessel,
          'Content-Type': 'application/ssml+xml',
          'X-Microsoft-OutputFormat': 'riff-24khz-16bit-mono-pcm',
          'User-Agent': 'newsspur-pipeline',
        },
        body: ssmlErstellen(text, stimme, tempo),
        signal: AbortSignal.timeout(30_000),
      });
      if (!antwort.ok) {
        const details = (await antwort.text().catch(() => '')).slice(0, 200);
        throw new Error(`Azure TTS antwortete mit ${antwort.status}${details ? `: ${details}` : ''}`);
      }
      const audio = Buffer.from(await antwort.arrayBuffer());
      if (audio.length < 44) throw new Error('Azure TTS lieferte keine Audiodaten');
      await writeFile(ausgabePfad, audio);
    },
  };
}

/** Versucht zuerst `haupt`; schlaegt das fehl, wird mit `reserve` erzeugt (z.B. Azure -> Piper). */
export function ttsMitReserve(haupt: TtsClient, reserve: TtsClient, log: (meldung: string) => void = console.warn): TtsClient {
  return {
    async erzeugen(text, ausgabePfad) {
      try {
        await haupt.erzeugen(text, ausgabePfad);
      } catch (fehler) {
        log(`Haupt-Stimme fehlgeschlagen, nutze Reserve-Stimme: ${(fehler as Error).message}`);
        await reserve.erzeugen(text, ausgabePfad);
      }
    },
  };
}

/**
 * Waehlt die Stimme aus den Umgebungsvariablen:
 * AZURE_SPEECH_KEY + AZURE_SPEECH_REGION -> Azure (optional AZURE_TTS_STIMME, AZURE_TTS_TEMPO),
 * PIPER_MODEL_PFAD -> Piper; sind beide gesetzt, ist Piper die Reserve. Ohne beides: undefined.
 */
export function ttsAusUmgebung(env: NodeJS.ProcessEnv = process.env): TtsClient | undefined {
  const azure =
    env.AZURE_SPEECH_KEY && env.AZURE_SPEECH_REGION
      ? erstelleAzureTtsClient({
          schluessel: env.AZURE_SPEECH_KEY,
          region: env.AZURE_SPEECH_REGION,
          stimme: env.AZURE_TTS_STIMME || undefined,
          tempo: env.AZURE_TTS_TEMPO || undefined,
        })
      : undefined;
  const piper = env.PIPER_MODEL_PFAD ? erstelleTtsClient(env.PIPER_MODEL_PFAD) : undefined;
  if (azure && piper) return ttsMitReserve(azure, piper);
  return azure ?? piper;
}
