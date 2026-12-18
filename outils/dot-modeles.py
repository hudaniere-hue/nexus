"""Installation explicite et vérifiée des modèles de Dot. Aucun téléchargement à l’exécution."""
import argparse
import hashlib
import os
import pathlib
import platform
import shutil
import subprocess
import sys
import urllib.request

DATA = pathlib.Path(os.environ.get('NEXUS_DATA_DIR') or pathlib.Path(__file__).resolve().parents[1] / 'data')
WHISPER = 'Systran/faster-whisper-small/resolve/536b0662742c02347bc0e980a01041f333bce120/'
WHISPER_BASE = 'Systran/faster-whisper-base/resolve/ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66/'
PIPER = 'rhasspy/piper-voices/resolve/890beba2eedb4aa016bdea94cd4f8b0b47dfd359/fr/fr_FR/'
QWEN = 'Qwen/Qwen3-1.7B-GGUF/resolve/90862c4b9d2787eaed51d12237eafdfe7c5f6077/'
MINILM = ('sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2/'
          'resolve/e8f8c211226b894fcb81acc59f3b34ba3efd5f42/')
LLAMA_CPU = ('https://github.com/abetlen/llama-cpp-python/releases/download/v0.3.19/'
             'llama_cpp_python-0.3.19-cp312-cp312-win_amd64.whl'
             '#sha256=1843b30d90e35296dbd9bd0b2b753b42f0fafa6aec6d2b1c0fff352f801bc89b')
MAC_ARM = sys.platform == 'darwin' and platform.machine() == 'arm64'
if MAC_ARM:
    # La roue macOS officielle utilise Metal. Le secours de Dot doit rester sur CPU.
    LLAMA_CPU = ('https://files.pythonhosted.org/packages/d7/0f/b26ceec20294f5d592ac137ccc2f10e91fa1f35bb8555906b5718a625ac1/'
                 'llama_cpp_python-0.3.19.tar.gz'
                 '#sha256=6816e4a0a74ae9a356e7a0546e13147543f01f695c86a28d940e4b86519acf13')
HASHES = {
    'LICENSE': '5de36594c10839788a8c589443a8ef9d8b8d17c65a1b5807206ae037fc36c6bd',
    'README.md': '60706b0c6aa38e0d1e73a7b21f98e50cad82ee1eaea636fd1f3a49617bccdb0d',
    'whisper/config.json': 'b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828',
    'whisper/README.md': '329373481008c7c38654aff8ecdcf0163c211557cc7ba8e2ef6f2f84b4f75ec8',
    'whisper/tokenizer.json': 'fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab',
    'whisper/vocabulary.txt': '34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913',
    'siwis.md': 'f75d76ec577b5e7a49a7462883d31ef65383022387818a9a0b75bdaf90b9010c',
    'siwis.onnx.json': '3b3efdbcdcae930c40d8255527170ec5c87bf05e510b67f53d75fd028df40f43',
    'tom.md': 'ece4132df4a1ae2f90e22c9f01539aec14acb7f8dc8ded64edd2051945d0f1e9',
    'tom.onnx.json': '2f7f885ad5a0aad802e3cc24e4f57239febdcb142b4876de5d238094674361cc'
}


def environment(root, cpu, create):
    venv = root / 'venv'
    exe = venv / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
    if create:
        if cpu and ((not MAC_ARM and os.name != 'nt') or sys.version_info[:2] != (3, 12) or sys.maxsize < 2**32):
            sys.exit('Le paquet CPU fourni demande Python 3.12 pour Windows x64 ou macOS arm64.')
        if not exe.is_file():
            subprocess.run([sys.executable, '-I', '-m', 'venv', str(venv)], check=True)
    if not exe.is_file() or not (venv / 'pyvenv.cfg').is_file():
        sys.exit('Environnement absent. Utilise --installer pour le préparer.')
    python = [str(exe), '-I', '-B', '-X', 'utf8']
    if create:
        requirements = [LLAMA_CPU] if cpu else ['faster-whisper==1.2.1', 'piper-tts==1.9.2']
        flags = ['--only-binary=:all:']
        env = os.environ.copy()
        if cpu and MAC_ARM:
            config = pathlib.Path(__file__).resolve().with_name('dot-cpu-mac.cmake')
            if not config.is_file():
                sys.exit('Configuration CPU Mac absente.')
            flags += ['--no-binary=llama-cpp-python', '--no-cache-dir',
                      '-Ccmake.define.CMAKE_PROJECT_INCLUDE=' + str(config)]
            env.update(CMAKE_ARGS='-DGGML_BLAS=ON', CMAKE_BUILD_PARALLEL_LEVEL='3')
        subprocess.run(python + ['-m', 'pip', '--disable-pip-version-check', 'install',
                                  *flags, *requirements], check=True, env=env)
    subprocess.run(python + ['-m', 'pip', '--disable-pip-version-check', 'check'], check=True)
    check = ('import llama_cpp as ll; assert not ll.llama_supports_gpu_offload()' if cpu else
             'from faster_whisper import WhisperModel; from piper_tts import PiperVoice, SynthesisConfig')
    subprocess.run(python + ['-c', check], check=True)


def install(model, remote, local, checksum=''):
    dest = ROOT / local
    if not args.verifier:
        dest.parent.mkdir(parents=True, exist_ok=True)
    checksum = checksum or HASHES[local]

    def valid(file):
        if not file.is_file() or file.stat().st_size == 0:
            return False
        with file.open('rb') as f:
            return hashlib.file_digest(f, 'sha256').hexdigest() == checksum
    if valid(dest):
        print(local, 'OK', flush=True)
        return
    if args.verifier:
        sys.exit('Fichier absent ou empreinte incorrecte : ' + local)
    print(local, flush=True)
    temp = dest.with_suffix(dest.suffix + '.part')
    url = 'https://huggingface.co/' + model + remote
    if temp.exists() and valid(temp):
        temp.replace(dest)
        return
    with urllib.request.urlopen(url, timeout=120) as response, temp.open('wb') as out:
        shutil.copyfileobj(response, out, length=1024*1024)
    if not valid(temp):
        sys.exit('Fichier incomplet ou empreinte incorrecte : ' + local)
    temp.replace(dest)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data-dir', default=DATA, type=pathlib.Path)
    parser.add_argument('--cpu', action='store_true', help='Installer le modèle de texte CPU à la place des voix')
    parser.add_argument('--rapide', action='store_true', help='Préparer le moteur vocal rapide complémentaire')
    parser.add_argument('--semantique', action='store_true', help='Préparer uniquement le modèle de recherche. Utilise les dépendances des voix.')
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--verifier', action='store_true', help='Tester les fichiers et les dépendances hors ligne')
    mode.add_argument('--installer', action='store_true', help='Installer dans un environnement Python isolé')
    args = parser.parse_args()
    if args.rapide:
        if args.cpu or args.semantique:
            parser.error('Préparer un seul modèle à la fois.')
        ROOT = args.data_dir.resolve() / '.local' / 'dot-voice' / 'whisper-base'
        for name, digest in {
            'config.json': '56a6d8110d311f19c8f0471e562832c7527f146b567275bfca59fcf7c184da9a',
            'README.md': 'b922acef3616e27b1d416260b63ba7114c732f0315012006781af2da69cd1ebf',
            'tokenizer.json': HASHES['whisper/tokenizer.json'],
            'vocabulary.txt': HASHES['whisper/vocabulary.txt'],
            'model.bin': 'd01c3014881c9c6f3133c182f3d2887eb6ca1c789a7538c5c007196857a0a6a9',
        }.items():
            install(WHISPER_BASE, name, name, digest)
        print('Whisper Base vérifié.', flush=True)
        sys.exit(0)
    if args.semantique:
        if args.cpu:
            parser.error('Choisis le modèle de texte ou la recherche.')
        ROOT = args.data_dir.resolve() / '.local' / 'dot-sens'
        install(MINILM, 'tokenizer.json', 'tokenizer.json',
                '2c3387be76557bd40970cec13153b3bbf80407865484b209e655e5e4729076b8')
        install(MINILM, 'onnx/model_quint8_avx2.onnx', 'model.onnx',
                '98a01d88b7de996cdea58c32ca71208c09968d143798814b2ea09d3439dc334f')
        print('Modèle de recherche MiniLM vérifié.', flush=True)
        sys.exit(0)
    ROOT = args.data_dir.resolve() / '.local' / ('dot-cpu' if args.cpu else 'dot-voice')
    environment(ROOT, args.cpu, args.installer)
    if args.cpu:
        install(QWEN, 'Qwen3-1.7B-Q8_0.gguf', 'qwen3-1.7b.gguf',
                '061b54daade076b5d3362dac252678d17da8c68f07560be70818cace6590cb1a')
        install(QWEN, 'LICENSE', 'LICENSE')
        install(QWEN, 'README.md', 'README.md')
        print('Modèle CPU vérifié.', flush=True)
        sys.exit(0)
    for name in ['config.json', 'tokenizer.json', 'vocabulary.txt', 'README.md', 'model.bin']:
        install(WHISPER, name, 'whisper/' + name,
                '3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671' if name == 'model.bin' else '')
    for voice, digest in [('siwis', 'b1d946fd68d0347155fa59bce0a018924abbef3c1561181db45ca463d83963ef'),
                          ('tom', 'bf65074ccdeeeeaa832e75edb1c0a513c01c9a972bdf085ff8a6e71ea234fd41')]:
        prefix = voice + '/medium/'
        install(PIPER, prefix + 'MODEL_CARD', voice + '.md')
        for ext in ('.onnx.json', '.onnx'):
            install(PIPER, prefix + 'fr_FR-' + voice + '-medium' + ext, voice + ext, digest if ext == '.onnx' else '')
    print('Modèles vocaux vérifiés.', flush=True)
