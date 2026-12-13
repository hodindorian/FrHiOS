"""Reconnaissance de la personne qui parle (« empreinte de voix »), sur la tablette.

Modèle : WeSpeaker ResNet34-LM entraîné sur VoxCeleb (ONNX, 26 Mo, licence CC-BY-4.0 :
https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34-LM). Il transforme quelques secondes de voix en un
vecteur de 256 nombres : deux extraits de la même personne donnent des vecteurs proches (similarité cosinus).

Profils : speaker/profiles.json = {"nom": {"emb": [...], "n": nombre d'extraits}} (moyenne des extraits).
"""

import json
import os
from pathlib import Path

import numpy as np

HOME = Path(os.environ.get('JARVIS_HOME', Path.home() / '.local/share/frhios/jarvis'))
DIR = HOME / 'speaker'
MODEL = DIR / 'voxceleb_resnet34_LM.onnx'
PROFILES = DIR / 'profiles.json'
SR = 16000


def _mel_bank(n_fft=512, n_mels=80, lo=20.0, hi=8000.0):
    mel = lambda f: 1127.0 * np.log(1.0 + f / 700.0)            # échelle de Kaldi
    mlo, mhi = mel(lo), mel(hi)
    centers = np.linspace(mlo, mhi, n_mels + 2)
    freqs = mel(np.arange(n_fft // 2 + 1) * SR / n_fft)
    bank = np.zeros((n_mels, n_fft // 2 + 1), np.float32)
    for m in range(n_mels):
        left, c, right = centers[m], centers[m + 1], centers[m + 2]
        up = (freqs - left) / (c - left)
        down = (right - freqs) / (right - c)
        bank[m] = np.maximum(0, np.minimum(up, down))
    return bank


_BANK = _mel_bank()
_WIN = (0.5 - 0.5 * np.cos(2 * np.pi * np.arange(400) / 399)) ** 0.85   # fenêtre « povey » de Kaldi


def fbank(audio):
    """80 bandes mel en log, fenêtres de 25 ms toutes les 10 ms, comme Kaldi (entrée : int16 ou float à l'échelle int16)."""
    a = np.asarray(audio, np.float32)
    if len(a) < 400:
        a = np.pad(a, (0, 400 - len(a)))
    n = 1 + (len(a) - 400) // 160
    idx = np.arange(400)[None, :] + 160 * np.arange(n)[:, None]
    fr = a[idx]
    fr = fr - fr.mean(1, keepdims=True)
    fr = np.concatenate([fr[:, :1], fr[:, 1:] - 0.97 * fr[:, :-1]], 1)   # pré-accentuation
    fr = fr * _WIN
    spec = np.abs(np.fft.rfft(fr, 512)) ** 2
    feats = np.log(np.maximum(spec @ _BANK.T, np.finfo(np.float32).eps))
    return (feats - feats.mean(0)).astype(np.float32)                    # normalisation par la moyenne


class Voices:
    def __init__(self):
        import onnxruntime as ort
        o = ort.SessionOptions()
        o.intra_op_num_threads = 2
        self.sess = ort.InferenceSession(str(MODEL), o, providers=['CPUExecutionProvider'])
        try:
            self.profiles = json.loads(PROFILES.read_text())
        except (OSError, ValueError):
            self.profiles = {}

    @staticmethod
    def available():
        return MODEL.exists()

    def embed(self, audio):
        e = self.sess.run(None, {'feats': fbank(audio)[None]})[0][0]
        return e / (np.linalg.norm(e) + 1e-9)

    def identify(self, audio, emb=None):
        """(nom, similarité) du profil le plus proche, ou (None, meilleure similarité)."""
        if not self.profiles or len(audio) < SR // 2:
            return None, 0.0
        e = self.embed(audio) if emb is None else emb
        best, score = None, -1.0
        for name, p in self.profiles.items():
            s = float(np.dot(e, np.asarray(p['emb'], np.float32)))
            if s > score:
                best, score = name, s
        return (best, score) if score >= p_threshold(self.profiles[best]) else (None, score)

    def closest(self, audio):
        """Meilleure similarité avec un profil connu (−1 sans profil)."""
        if not self.profiles or len(audio) < SR // 3:
            return -1.0
        e = self.embed(audio)
        return max(float(np.dot(e, np.asarray(p['emb'], np.float32))) for p in self.profiles.values())

    def learn(self, name, emb, refresh=10):
        """Ajoute un extrait reconnu au profil (300 au plus) ; le profil est recalculé tous les `refresh` extraits."""
        f = DIR / f'{name}.npy'
        try:
            embs = np.load(f)
        except (OSError, ValueError):
            embs = np.zeros((0, 256), np.float32)
        embs = np.concatenate([embs, emb[None].astype(np.float32)])[-300:]
        np.save(f, embs)
        if len(embs) % refresh == 0 or name not in self.profiles:
            self._profile(name, list(embs))

    def enroll(self, name, clips):
        embs = [self.embed(c) for c in clips if len(c) >= SR // 2]
        if not embs:
            return 0
        np.save(DIR / f'{name}.npy', np.stack(embs).astype(np.float32)[-300:])
        self._profile(name, embs)
        return len(embs)

    def _profile(self, name, embs):
        m = np.mean(embs, 0)
        m = m / (np.linalg.norm(m) + 1e-9)
        sims = [float(np.dot(e, m)) for e in embs]
        # seuil propre à cette voix : un peu sous la moins bonne ressemblance de ses propres extraits
        # (mesuré : la voix du propriétaire 0,41-0,72, les autres voix 0,33 au plus → entre 0,36 et 0,42)
        thr = float(max(0.36, min(0.42, np.percentile(sims, 10) - 0.12)))
        self.profiles[name] = {'emb': m.round(5).tolist(), 'n': len(embs), 'seuil': round(thr, 3)}
        tmp = PROFILES.with_suffix('.tmp')
        tmp.write_text(json.dumps(self.profiles))
        os.replace(tmp, PROFILES)


def p_threshold(p):
    return float(p.get('seuil', 0.5))
