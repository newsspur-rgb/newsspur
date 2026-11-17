import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { erstelleTtsClient } from '../../src/reel/tts.js';

function fakeProzess(exitCode: number, stderrText = '') {
  const proc: any = new EventEmitter();
  proc.stdin = { write: vi.fn(), end: vi.fn() };
  proc.stderr = new EventEmitter();
  setTimeout(() => {
    if (stderrText) proc.stderr.emit('data', Buffer.from(stderrText));
    proc.emit('close', exitCode);
  }, 0);
  return proc;
}

describe('erstelleTtsClient', () => {
  it('ruft python3 -m piper mit dem Modellpfad auf und schreibt den Text auf stdin', async () => {
    const spawnImpl = vi.fn(() => fakeProzess(0));
    const client = erstelleTtsClient('/pfad/modell.onnx', spawnImpl as any);

    await client.erzeugen('Hallo Welt', '/tmp/out.wav');

    expect(spawnImpl).toHaveBeenCalledWith('python3', ['-m', 'piper', '--model', '/pfad/modell.onnx', '--output_file', '/tmp/out.wav']);
    const proc = spawnImpl.mock.results[0].value;
    expect(proc.stdin.write).toHaveBeenCalledWith('Hallo Welt');
  });

  it('wirft einen Fehler mit stderr-Inhalt, wenn piper mit Exit-Code != 0 endet', async () => {
    const spawnImpl = vi.fn(() => fakeProzess(1, 'Modell nicht gefunden'));
    const client = erstelleTtsClient('/pfad/modell.onnx', spawnImpl as any);

    await expect(client.erzeugen('Text', '/tmp/out.wav')).rejects.toThrow('Modell nicht gefunden');
  });
});

describe('Azure-Stimme', () => {
  const okAntwort = (bytes = 2000) => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(bytes), text: async () => '' });

  it('schickt SSML mit Conrad-Stimme, ruhigerem Tempo und escaped Text an die Region', async () => {
    const { erstelleAzureTtsClient } = await import('../../src/reel/tts.js');
    const fetchImpl = vi.fn(async () => okAntwort());
    const ziel = path.join(await mkdtemp(path.join(tmpdir(), 'tts-')), 'out.wav');
    const client = erstelleAzureTtsClient({ schluessel: 'k', region: 'germanywestcentral' }, fetchImpl as any);

    await client.erzeugen('Schlagzeile <b>& "mehr"</b>. Zweiter Satz.', ziel);

    const [url, init] = fetchImpl.mock.calls[0] as any;
    expect(url).toBe('https://germanywestcentral.tts.speech.microsoft.com/cognitiveservices/v1');
    expect(init.headers['Ocp-Apim-Subscription-Key']).toBe('k');
    expect(init.headers['X-Microsoft-OutputFormat']).toBe('riff-24khz-16bit-mono-pcm');
    expect(init.body).toContain('<voice name="de-DE-ConradNeural"><prosody rate="-6%">');
    expect(init.body).toContain('Schlagzeile &lt;b&gt;&amp; &quot;mehr&quot;&lt;/b&gt;.<break time="400ms"/>Zweiter Satz.');
    expect(init.body).not.toContain('<b>');
    expect((await stat(ziel)).size).toBe(2000);
  });

  it('meldet Fehler der Schnittstelle mit Statuscode', async () => {
    const { erstelleAzureTtsClient } = await import('../../src/reel/tts.js');
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 401, text: async () => 'Unauthorized', arrayBuffer: async () => new ArrayBuffer(0) }));
    const client = erstelleAzureTtsClient({ schluessel: 'falsch', region: 'westeurope' }, fetchImpl as any);
    await expect(client.erzeugen('Text', '/tmp/x.wav')).rejects.toThrow('Azure TTS antwortete mit 401: Unauthorized');
  });

  it('lehnt unsichere Werte fuer Region, Stimme und Tempo ab', async () => {
    const { erstelleAzureTtsClient } = await import('../../src/reel/tts.js');
    expect(() => erstelleAzureTtsClient({ schluessel: 'k', region: 'evil.com/x' })).toThrow('Region');
    expect(() => erstelleAzureTtsClient({ schluessel: 'k', region: 'westeurope', stimme: 'x"/><audio src="y' })).toThrow('Stimmenname');
    expect(() => erstelleAzureTtsClient({ schluessel: 'k', region: 'westeurope', tempo: 'schnell' })).toThrow('Sprechtempo');
  });
});

describe('Reserve-Stimme und Auswahl', () => {
  it('nutzt die Reserve, wenn die Haupt-Stimme scheitert', async () => {
    const { ttsMitReserve } = await import('../../src/reel/tts.js');
    const haupt = { erzeugen: vi.fn(async () => { throw new Error('Kontingent leer'); }) };
    const reserve = { erzeugen: vi.fn(async () => {}) };
    const log = vi.fn();
    await ttsMitReserve(haupt, reserve, log).erzeugen('Text', '/tmp/a.wav');
    expect(reserve.erzeugen).toHaveBeenCalledWith('Text', '/tmp/a.wav');
    expect(log.mock.calls[0][0]).toContain('Kontingent leer');
  });

  it('waehlt die Stimme anhand der Umgebungsvariablen', async () => {
    const { ttsAusUmgebung } = await import('../../src/reel/tts.js');
    expect(ttsAusUmgebung({})).toBeUndefined();
    expect(ttsAusUmgebung({ PIPER_MODEL_PFAD: '/m.onnx' })).toBeDefined();
    expect(ttsAusUmgebung({ AZURE_SPEECH_KEY: 'k', AZURE_SPEECH_REGION: 'westeurope' })).toBeDefined();
    expect(ttsAusUmgebung({ AZURE_SPEECH_KEY: 'k' })).toBeUndefined(); // Region fehlt
  });
});
