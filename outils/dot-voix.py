"""Moteur vocal de NEXUS Dot. Une requête JSON par ligne, tout en RAM, sans accès réseau."""
import os
os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', OMP_NUM_THREADS='2',
                  OPENBLAS_NUM_THREADS='1', TOKENIZERS_PARALLELISM='false')
import base64
import io
import json
import re
from pathlib import Path
import sys
import wave

ROOT = Path(sys.argv[1]).resolve()
FAST = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else ROOT / 'whisper-base'
recognizers = {}
speaker = None
current_voice = None


def prepare(fast=False):
    fast = fast and all((FAST / name).is_file() for name in ('model.bin', 'tokenizer.json', 'config.json', 'vocabulary.txt'))
    if fast not in recognizers:
        from faster_whisper import WhisperModel
        try:
            recognizers[fast] = WhisperModel(str(FAST if fast else ROOT / 'whisper'), device='cpu',
                                             compute_type='int8', cpu_threads=2, local_files_only=True)
        except Exception:
            if fast:
                return prepare(False)
            raise
    return recognizers[fast], fast


def listen(pcm, fast=False, dictionary=''):
    import numpy as np
    audio = np.frombuffer(base64.b64decode(pcm, validate=True), dtype='<i2').astype('float32') / 32768
    if len(audio) < 2400 or len(audio) > 16000 * 32 or np.max(np.abs(audio)) < .007:
        return {'text': ''}
    recognizer, base = prepare(fast)
    segments, _ = recognizer.transcribe(audio, language='fr', beam_size=1 if base else 2, temperature=0,
                                       hotwords='Dot, NEXUS, projets, sessions, Luna, Astra, Claude, Gemini, Qwen, T3, GPU, ' + dictionary[:300],
                                       condition_on_previous_text=False, vad_filter=True,
                                       vad_parameters={'min_silence_duration_ms': 450, 'speech_pad_ms': 180})
    accepted = [s for s in segments if s.no_speech_prob < .75 and s.avg_logprob > -1.2]
    text = ' '.join(s.text.strip() for s in accepted).strip()
    # Un seul résultat définitif. Les échéances et accords vocaux bénéficient d'une seconde lecture.
    sensitive = re.search(r"\b(?:confirm\w*|valide\w*|rappel\w*|annule\w*|supprim\w*|coordonn\w*|astra|rentr\w*|jouer|travail|profil|économie)\b", text, re.I)
    # Une ambiguïté constatée en français. Relire le son sans substituer un mot arbitraire.
    uncertain = re.search(r"\bactivité(?: en cours)? dans (?:les|mes|nos) proches\b", text, re.I)
    if base and accepted and (sensitive or uncertain or min(s.avg_logprob for s in accepted) < -.48):
        precise = listen(pcm, False, dictionary)
        precise['checked'] = True
        return precise
    return {'text': text, 'engine': 'base' if base else 'small'}


def speak(text, voice, rate):
    global speaker, current_voice
    from piper_tts import PiperVoice, SynthesisConfig
    if voice not in ('siwis', 'tom') or not 1 <= len(text) <= 500:
        raise ValueError('Demande de synthèse incorrecte')
    if not speaker or current_voice != voice:
        from piper_tts.config import PiperConfig
        import onnxruntime as ort
        model = ROOT / (voice + '.onnx')
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 2
        opts.inter_op_num_threads = 1
        opts.add_session_config_entry('session.intra_op.allow_spinning', '0')
        session = ort.InferenceSession(str(model), sess_options=opts, providers=['CPUExecutionProvider'])
        config = json.loads(model.with_suffix('.onnx.json').read_text(encoding='utf-8'))
        speaker = PiperVoice(session=session, config=PiperConfig.from_dict(config))
        current_voice = voice
    output = io.BytesIO()
    with wave.open(output, 'wb') as wav:
        speaker.synthesize_wav(text, wav, syn_config=SynthesisConfig(length_scale=1 / min(1.5, max(.7, rate))))
    return {'wav': base64.b64encode(output.getvalue()).decode('ascii')}


for line in sys.stdin:
    try:
        job = json.loads(line)
        if job['op'] == 'warm':
            prepare()
            if job.get('fast'):
                prepare(True)
            speak("Bonjour.", job['voice'], 1)
            result = {'ready': True}
        elif job['op'] == 'listen':
            result = listen(job['pcm'], job.get('fast') is True, job.get('dictionary', ''))
        elif job['op'] == 'speak':
            result = speak(job['text'], job['voice'], job['rate'])
        else:
            raise ValueError('Opération inconnue')
    except Exception as exc:
        # Pas de transcription ni de son dans les journaux, même en cas d'erreur.
        result = {'error': type(exc).__name__}
    print(json.dumps(result, ensure_ascii=True), flush=True)
