"""Un tour avec Qwen3 en local. Deux fils de calcul, aucune écoute réseau, aucun accès GPU."""
import json
import os
import pathlib
import sys

os.environ.update(OMP_NUM_THREADS='2', OPENBLAS_NUM_THREADS='1', HF_HUB_OFFLINE='1')
import llama_cpp

CONTEXT = 4096


def emit(value):
    print(json.dumps(value, ensure_ascii=True), flush=True)


def prompt_tokens(model, messages, limit):
    def encode(text):
        return model.tokenize(text.encode('utf-8'), add_bos=False, special=True)

    def wrap(item):
        text = str(item['content']).replace('<|', '< |').replace('|>', '| >')
        return '<|im_start|>' + item['role'] + '\n' + text + '<|im_end|>\n'

    # Gabarit de Qwen3 sans raisonnement affiché. Garder la demande courante entière.
    end = encode(wrap(messages[-1]) + '<|im_start|>assistant\n<think>\n\n</think>\n\n')
    if len(end) > limit - 260:
        return None
    intro = encode('<|im_start|>system\n')
    body = model.tokenize(messages[0]['content'].encode('utf-8'), add_bos=False, special=False)
    close = encode('<|im_end|>\n')
    body = body[:min(1500, limit - len(intro) - len(close) - len(end))]
    prefix = intro + body + close
    recent = []
    for i in range(len(messages)-2, 1, -2):
        pair = encode(wrap(messages[i-1]) + wrap(messages[i]))
        if len(prefix)+len(pair)+len(recent)+len(end) > limit:
            break
        recent = pair + recent
    return prefix + recent + end


def main():
    job = json.loads(sys.stdin.readline())
    if llama_cpp.llama_supports_gpu_offload():
        emit({'error': 'backend'})
        return
    model_path = pathlib.Path(sys.argv[1]).resolve() / 'qwen3-1.7b.gguf'
    if not model_path.is_file():
        emit({'error': 'missing'})
        return
    model = llama_cpp.Llama(model_path=str(model_path), n_ctx=CONTEXT, n_threads=2,
                            n_threads_batch=2, n_gpu_layers=0, n_batch=128, use_mmap=True,
                            use_mlock=False, verbose=False)
    max_tokens = 128 if job.get('short') else 520
    tokens = prompt_tokens(model, job['messages'], CONTEXT - max_tokens - 8)
    if not tokens:
        emit({'error': 'long'})
        return
    result = []
    for chunk in model.create_completion(prompt=tokens, max_tokens=max_tokens, stream=True,
                                         temperature=0.4, top_p=0.8, top_k=20, repeat_penalty=1.09,
                                         stop=['<|im_end|>', '<|im_start|>', '<|endoftext|>']):
        part = chunk['choices'][0]['text']
        if part:
            result.append(part)
            emit({'part': part})
    count = len(model.tokenize(''.join(result).encode('utf-8'), add_bos=False))
    emit({'tokens': len(tokens) + count, 'done': True})


if __name__ == '__main__':
    try:
        main()
    except Exception:
        emit({'error': 'model'})
        sys.exit(1)
