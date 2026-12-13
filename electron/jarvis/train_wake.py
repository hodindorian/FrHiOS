"""Entraîne le détecteur du mot d'éveil « Jarvis » (dit seul, en français), directement sur l'appareil.

Il n'existe pas de modèle tout fait pour « Jarvis » seul en français (« hey jarvis » d'openWakeWord est
anglais et ne réagit pas). On en fabrique un petit :
  1. des milliers de « Jarvis » de synthèse (Piper : 129 voix françaises, débit et intonation variés),
     plus les vrais « Jarvis » de l'utilisateur enregistrés par l'assistant (wake/user/pos/*.wav) ;
  2. des phrases françaises sans « Jarvis », des mots proches (j'arrive, jardin…), du bruit,
     plus les fausses détections refusées par l'assistant (wake/user/neg/*.wav) ;
  3. chaque extrait de 2 s passe dans le modèle d'empreintes vocales d'openWakeWord (16 × 96 valeurs) ;
  4. un petit réseau de neurones apprend à reconnaître la fin de « Jarvis » dans ces empreintes.
Résultat : wake/jarvis.npz (poids lus par jarvis.py, sans pickle). Durée : 10 à 20 min sur 4 cœurs.

Utilisation : python train_wake.py [--quick | --big]    (progression sur la sortie standard, une ligne JSON par étape)
"""
import json
import os
import random
import sys
import time
import wave
from pathlib import Path

import numpy as np

HOME = Path(os.environ.get('JARVIS_HOME', Path.home() / '.local/share/frhios/jarvis'))
WAKE = HOME / 'wake'
VOICES = HOME / 'voices'
SR = 16000
CLIP = 2 * SR             # 2 s = 16 empreintes de 80 ms, ce que voit le détecteur
QUICK = '--quick' in sys.argv
# --big : entraînement intensif (1 h 30 à 3 h, tablette au repos) : 4 fois plus d'exemples, les voix naturelles
# Supertonic en plus de Piper, des phrases inventées en plus des phrases écrites, 1 h 30 d'écoute pour trouver
# les pièges, 4 tours de « négatifs difficiles » et un réseau plus grand.
BIG = '--big' in sys.argv and not QUICK

POS_FR = ['Jarvisse.', 'Jarvisse !', 'Djarvisse.', 'Jarvis.', 'Jarvisse ?']   # le phonétiseur lit « Jarvis » « Jarvi »
POS_EN = ['Jarvis.', 'Jarvis!', 'Jarvis?', 'Jarvis,']
PREFIXES = ['', '', '', '', 'Hé', 'Dis', 'Dis-moi', 'Ok', 'Bonjour', 'Salut']
NEAR = ['Jardin', 'J\'arrive', 'Charvet', 'Jarre', 'Service', 'Gervais', 'Javel', 'Garage', 'Jaguar', 'Jarnac',
        'Harvey', 'Marvin', 'Jacques', 'Gare vide', 'J\'avais', 'Jarvi', 'Jars', 'Travis', 'Chavire', 'J\'ai vu']
NEAR_EN = ['Travis.', 'Service.', 'Nervous.', 'Harvest.', 'Davis.', 'Marvin.', 'Jarred.', 'Garbage.', 'Jars.', 'Purvis.', 'Carvings.', 'Java.']
SENTENCES_EN = """I will be home in ten minutes.
The weather is lovely today.
Could you pass me the salt please?
We watched a great movie last night.
The meeting has been moved to Thursday.
This song is playing everywhere right now.
My brother arrives on the noon train.
Thanks a lot, that is very kind of you.
The traffic was terrible this morning.
Let us go for a walk in the park.""".split('\n')
SENTENCES = """Il fait beau aujourd'hui, on pourrait sortir.
Tu as vu le match hier soir ?
Je vais faire des courses en fin d'après-midi.
La réunion est décalée à quinze heures.
Passe-moi le sel, s'il te plaît.
On regarde un film ce soir ou une série ?
Les enfants rentrent de l'école à seize heures trente.
J'ai oublié mes clés dans la voiture.
Le train a encore du retard ce matin.
Il faudrait appeler le plombier pour la fuite.
Qu'est-ce qu'on mange ce soir ?
Je reviens dans cinq minutes.
La météo annonce de la pluie pour demain.
Tu peux baisser un peu le son ?
C'est l'anniversaire de ta mère samedi.
Bonsoir à tous et bienvenue dans le journal de vingt heures.
Le gouvernement a présenté son projet de loi ce matin.
Les températures vont baisser cette semaine.
Notre invité ce soir est un grand chef cuisinier.
Après la publicité, la suite de notre émission.
Il marque ! Quel but magnifique !
Ajoutez la farine et mélangez doucement.
Je crois que le chat a faim.
On se retrouve devant le cinéma à vingt heures.
Ce livre est vraiment passionnant.
Tu as pensé à arroser les plantes ?
Le colis devrait arriver jeudi.
J'arrive, attends-moi deux secondes.
Le jardin est plein de fleurs au printemps.
Il a garé sa voiture devant le garage.
Charles et Gervais sont partis en vacances.
La javel est sous l'évier.
Merci beaucoup, c'est très gentil.
Allume la lumière du salon.
Éteins la télé, on va se coucher.
Mets un peu de musique douce.
Quelle heure est-il ?
Je n'ai pas bien compris ce que tu as dit.
On part en week-end à la montagne.
Les prix ont encore augmenté au supermarché.
Elle travaille dans un hôpital à Lyon.
Ce soir, il y a un concert au parc.
Tu veux un café ou un thé ?
Le chien aboie depuis ce matin.
Nous avons visité le musée dimanche dernier.
L'avion décolle à sept heures.
Je dois finir ce dossier avant lundi.
Ferme la fenêtre, il fait froid.
Le boulanger fait un pain excellent.
Tu peux m'aider à porter les cartons ?
Les vacances approchent enfin.
Il y a des bouchons sur le périphérique.
J'ai rendez-vous chez le médecin demain.
On a gagné trois à un, c'était serré.
La chanson passe en boucle à la radio.
Mon frère arrive par le train de midi.
Il pleut des cordes depuis hier.
Tu as éteint le four ?
Bonne nuit, à demain.
Voici les titres de l'actualité.""".split('\n')


def log(**kw):
    print(json.dumps(kw, ensure_ascii=False), flush=True)


def resample(a, sr):
    a = a.astype(np.float32)
    if sr == SR:
        return a
    n = int(len(a) * SR / sr)
    return np.interp(np.linspace(0, len(a) - 1, n), np.arange(len(a)), a).astype(np.float32)


def read_wav(path):
    with wave.open(str(path)) as w:
        a = np.frombuffer(w.readframes(w.getnframes()), np.int16)
        if w.getnchannels() > 1:
            a = a.reshape(-1, w.getnchannels()).mean(axis=1)
        return resample(a, w.getframerate())


def trim(a, thr=0.02):
    """Coupe le silence avant et après (seuil relatif au pic)."""
    if not len(a):
        return a
    env = np.convolve(np.abs(a), np.ones(160) / 160, mode='same')
    idx = np.where(env > thr * env.max())[0]
    return a[idx[0]:idx[-1] + 1] if len(idx) else a


class Synth:
    """Voix de synthèse : les voix françaises de Piper (peu nombreuses) et la voix anglaise « libritts_r »
    (904 personnes différentes). Un « Jarvis » anglais ressemble à celui qu'on dit en français ; pour que le
    détecteur n'apprenne pas « voix anglaise = Jarvis », ces mêmes voix disent aussi les phrases négatives."""

    def __init__(self):
        from piper_tts import PiperVoice, SynthesisConfig
        self.cfg = SynthesisConfig
        self.fr, self.en = [], []      # (voix, id d'orateur)
        for f in sorted(VOICES.glob('fr_FR-*-medium.onnx')):
            v = PiperVoice.load(str(f))
            n = v.config.num_speakers
            self.fr += [(v, s if n > 1 else None) for s in range(n)]
        f = VOICES / 'en' / 'en_US-libritts_r-medium.onnx'
        if f.exists():
            v = PiperVoice.load(str(f))
            self.en = [(v, s) for s in range(v.config.num_speakers)]
        if not self.fr:
            raise SystemExit('aucune voix Piper française dans ' + str(VOICES))
        self.st = None
        if BIG and (HOME / 'supertonic').exists():
            try:                                       # voix naturelles (5 d'homme, 5 de femme), en français
                from supertonic import TTS
                self.st = TTS(model_dir=str(HOME / 'supertonic'), auto_download=False,
                              intra_op_num_threads=int(os.environ.get('JARVIS_THREADS') or 2))
                styles = [self.st.get_voice_style(voice_name=n) for n in ('M1', 'M2', 'M3', 'M4', 'M5', 'F1', 'F2', 'F3', 'F4', 'F5')]
                self.fr += [('st', st) for st in styles]
            except Exception as e:
                print(json.dumps({'step': 'info', 'supertonic': str(e)[:200]}), flush=True)
                self.st = None

    def say(self, text, voice, rnd=random):
        v, spk = voice
        if v == 'st':
            if not text.strip():
                return np.zeros(1, np.float32)
            wav, _ = self.st.synthesize(text.replace('Jarvisse', 'Jarvis').replace('Djarvisse', 'Jarvis'), voice_style=spk,
                                        total_steps=5, speed=rnd.uniform(0.9, 1.15), silence_duration=0.05, lang='fr')
            a = np.asarray(wav, np.float32).reshape(-1)
            return resample((np.clip(a, -1, 1) * 32767).astype(np.int16), 44100)
        cfg = self.cfg(speaker_id=spk, length_scale=rnd.uniform(0.85, 1.2), noise_scale=rnd.uniform(0.5, 0.8),
                       noise_w_scale=rnd.uniform(0.6, 1.0))
        chunks = list(v.synthesize(text, syn_config=cfg))
        a = np.concatenate([c.audio_int16_array for c in chunks]) if chunks else np.zeros(1, np.int16)
        return resample(a, v.config.sample_rate)


def norm(a, peak):
    m = np.abs(a).max() or 1
    return a * (peak / m)


def noise(n, rnd):
    kind = rnd.random()
    w = np.random.randn(n).astype(np.float32)
    if kind < 0.4:                                    # bruit rose (ventilation, frigo)
        w = np.cumsum(w); w -= np.convolve(w, np.ones(400) / 400, mode='same')
    elif kind < 0.6:                                  # ronflement grave
        t = np.arange(n) / SR
        w = np.sin(2 * np.pi * rnd.uniform(50, 120) * t) + 0.3 * w
    return norm(w, 1.0)


def place(clip, part, end):
    """Ajoute `part` dans `clip` pour qu'il se termine à l'échantillon `end` (coupe ce qui dépasse)."""
    end = min(end, len(clip))
    if end <= 0 or not len(part):
        return
    start = end - len(part)
    s0 = max(0, start)
    clip[s0:end] += part[s0 - start:]


def background(rnd, speech_pool, room):
    c = np.zeros(CLIP, np.float32)
    r = rnd.random()
    if room and r < 0.35:                             # vrai bruit de la pièce (enregistré par l'assistant)
        a = rnd.choice(room)
        if len(a) > CLIP:
            i = rnd.randrange(len(a) - CLIP); c += a[i:i + CLIP] * rnd.uniform(0.5, 2.0)
    elif r < 0.65:
        c += noise(CLIP, rnd) * rnd.uniform(100, 1500)
    elif r < 0.85 and speech_pool:                    # télé / radio au loin
        a = rnd.choice(speech_pool)
        i = rnd.randrange(max(1, len(a) - CLIP))
        seg = a[i:i + CLIP]
        c[:len(seg)] += norm(seg, rnd.uniform(300, 2000))
    return c


def augment(a, rnd):
    """Variation de vitesse et de volume, écho léger de pièce."""
    f = rnd.uniform(0.9, 1.1)
    a = np.interp(np.arange(0, len(a) - 1, f), np.arange(len(a)), a).astype(np.float32)
    if rnd.random() < 0.4:
        d = int(rnd.uniform(0.01, 0.05) * SR)
        e = np.zeros_like(a); e[d:] = a[:-d] * rnd.uniform(0.2, 0.5); a = a + e
    return a



def _pack(arrs):
    arrs = [np.asarray(a, np.float32) for a in arrs]
    return np.concatenate(arrs) if arrs else np.zeros(0, np.float32), np.array([len(a) for a in arrs], np.int64)


def _unpack(flat, lens):
    out, o = [], 0
    for n in lens:
        out.append(flat[o:o + n]); o += n
    return out


def save_cache(path, jarvis, speech, near):
    jf, jl = _pack([j for j, _ in jarvis])
    pf, pl = _pack([p if p is not None else np.zeros(0) for _, p in jarvis])
    sf, sl = _pack(speech)
    nf, nl = _pack(near)
    tmp = path.with_suffix('.tmp.npz')
    np.savez(tmp, jf=jf, jl=jl, pf=pf, pl=pl, sf=sf, sl=sl, nf=nf, nl=nl)
    os.replace(tmp, path)


def load_cache(path):
    if not path.exists():
        return None, None, None
    d = np.load(path, allow_pickle=False)
    pres = _unpack(d['pf'], d['pl'])
    jarvis = [(j, p if len(p) else None) for j, p in zip(_unpack(d['jf'], d['jl']), pres)]
    return jarvis, _unpack(d['sf'], d['sl']), _unpack(d['nf'], d['nl'])



def make_stream(rnd, speech, near, room, extra, minutes):
    """Plusieurs minutes de paroles (phrases, mots proches de « Jarvis »), silences et bruits, sans « Jarvis »."""
    parts, total = [], 0
    while total < minutes * 60 * SR:
        r = rnd.random()
        if r < 0.75:
            a = norm(augment(rnd.choice(speech), rnd), rnd.uniform(3000, 26000))
        elif r < 0.9:
            a = norm(augment(rnd.choice(near), rnd), rnd.uniform(3000, 26000))
        elif extra:
            a = rnd.choice(extra)
        else:
            a = noise(int(rnd.uniform(1, 3) * SR), rnd) * rnd.uniform(100, 1500)
        gap = np.zeros(int(rnd.uniform(0.05, 1.2) * SR), np.float32)
        parts += [a.astype(np.float32), gap]
        total += len(a) + len(gap)
    s = np.concatenate(parts)
    bg = np.random.randn(len(s)).astype(np.float32) * rnd.uniform(50, 300)
    if room:
        r = np.concatenate(room)
        bg += np.resize(r, len(s))
    return s + bg


def stream_windows(af, audio):
    """Ce que voit le détecteur en vrai : une fenêtre de 16 empreintes à chaque pas de 80 ms."""
    af.reset()
    a = np.clip(audio, -32767, 32767).astype(np.int16)
    out = []
    for i in range(0, len(a) - 1280, 1280):
        af(a[i:i + 1280])
        out.append(af.get_features(16).reshape(-1))
    return np.array(out[20:], np.float32)


def count_triggers(p, thr):
    """Même règle que jarvis.py : 2 pas d'affilée au-dessus du seuil (ou un seul ≥ 0,97), puis 2 s de pause."""
    n = cons = 0
    last = -100
    for i, v in enumerate(p):
        cons = cons + 1 if v >= thr else 0
        if (cons >= 2 or v >= 0.97) and i - last > 25:
            n += 1; last = i; cons = 0
    return n


def invent(rnd, en=False):
    """Phrase inventée à partir des mots des phrases écrites : plus de variété de sons pour les exemples à refuser."""
    words = [w for t in (SENTENCES_EN if en else SENTENCES) for w in t.replace('?', ' ').replace('.', ' ').split()]
    words += [w.strip('.') for w in (NEAR_EN if en else NEAR)]
    return ' '.join(rnd.choice(words) for _ in range(rnd.randint(4, 12))) + rnd.choice(['.', ' ?', ' !'])


def main():
    rnd = random.Random(1234)
    np.random.seed(1234)
    t0 = time.time()
    synth = Synth()
    log(step='voix', francaises=len(synth.fr), anglaises=len(synth.en))
    n_pos = 600 if QUICK else 9600 if BIG else 2400
    n_neg_speech = 500 if QUICK else 8000 if BIG else 2000

    # --- matière première (voix de synthèse gardées en cache : un réentraînement avec les enregistrements
    #     de l'utilisateur ne refait pas la synthèse, qui prend l'essentiel du temps)
    cache = WAKE / f'synth2-{n_pos}-{n_neg_speech}.npz'
    jarvis, speech, near = load_cache(cache)
    if jarvis is None:
        jarvis, speech, near = [], [], []
        voices = synth.fr + synth.en
        for i in range(n_pos // 2):
            en = synth.en and i % 10 >= 3                 # 70 % voix anglaises (variété), 30 % françaises
            v = synth.en[i * 7 % len(synth.en)] if en else synth.fr[i % len(synth.fr)]
            pre = rnd.choice(PREFIXES) if not en else ''
            txt = rnd.choice(POS_EN if en else POS_FR)
            jarvis.append((trim(synth.say(txt, v, rnd)), trim(synth.say(pre, v, rnd)) if pre else None))
            if i % 100 == 0:
                log(step='jarvis', fait=i, total=n_pos // 2)
        for i in range(n_neg_speech // 4):
            en = synth.en and i % 2
            v = rnd.choice(synth.en) if en else rnd.choice(synth.fr)
            speech.append(synth.say(invent(rnd, en) if BIG and i % 2 else rnd.choice(SENTENCES_EN if en else SENTENCES), v, rnd))
            near.append(trim(synth.say(rnd.choice(NEAR_EN if en else NEAR), v, rnd)))
            if i % 100 == 0:
                log(step='phrases', fait=i, total=n_neg_speech // 4)
        save_cache(cache, jarvis, speech, near)
    user_pos = [trim(read_wav(f)) for f in sorted((WAKE / 'user/pos').glob('*.wav'))]
    user_neg = [read_wav(f) for f in sorted((WAKE / 'user/neg').glob('*.wav'))]
    room = [read_wav(f) for f in sorted((WAKE / 'user/room').glob('*.wav'))]
    log(step='enregistrements', jarvis_utilisateur=len(user_pos), refus=len(user_neg), bruit=len(room))

    # --- extraits de 2 s : positifs (fin de « Jarvis » à 0-250 ms de la fin de l'extrait)
    X, y, grp = [], [], []
    def add(clip, label, g):
        clip = np.clip(clip, -32767, 32767).astype(np.int16)
        X.append(clip); y.append(label); grp.append(g)

    for k in range(n_pos):
        j, pre = jarvis[k % len(jarvis)]
        voice_group = k % len(jarvis)
        j = augment(j, rnd)
        c = background(rnd, speech, room)
        end = CLIP - int(rnd.uniform(0, 0.25) * SR)
        peak = rnd.uniform(4000, 26000)
        place(c, norm(j, peak), end)
        if pre is not None:
            place(c, norm(pre, peak * rnd.uniform(0.7, 1.1)), end - len(j) - int(rnd.uniform(0.02, 0.2) * SR))
        add(c, 1, voice_group)
    for k, j in enumerate(user_pos * max(1, 400 // max(1, len(user_pos)))):   # la vraie voix compte beaucoup
        c = background(rnd, speech, room)
        place(c, norm(augment(j, rnd), rnd.uniform(3000, 26000)), CLIP - int(rnd.uniform(0, 0.25) * SR))
        add(c, 1, 10000 + k % 7)

    # --- négatifs
    for k in range(n_neg_speech):
        c = background(rnd, speech, room)
        a = rnd.choice(speech)
        i = rnd.randrange(max(1, len(a) - CLIP))
        seg = augment(a[i:i + CLIP], rnd)[:CLIP]
        c[:len(seg)] += norm(seg, rnd.uniform(3000, 26000))
        add(c, 0, -1)
    for k in range(n_neg_speech // 2):
        c = background(rnd, speech, room)
        place(c, norm(augment(rnd.choice(near), rnd), rnd.uniform(3000, 26000)), CLIP - int(rnd.uniform(0, 0.25) * SR))
        add(c, 0, -1)
    for k in range(n_neg_speech // 3):          # début de « Jarvis » seulement, ou « Jarvis » fini depuis longtemps
        j, _ = rnd.choice(jarvis)
        c = background(rnd, speech, room)
        if rnd.random() < 0.5:
            part = j[:int(len(j) * rnd.uniform(0.3, 0.6))]
            place(c, norm(part, rnd.uniform(3000, 26000)), CLIP - int(rnd.uniform(0, 0.1) * SR))
        else:
            place(c, norm(j, rnd.uniform(3000, 26000)), CLIP - int(rnd.uniform(0.9, 1.3) * SR))
        add(c, 0, -1)
    for k in range(n_neg_speech // 4):
        add(background(rnd, speech, room), 0, -1)
    for k, a in enumerate(user_neg * max(1, 200 // max(1, len(user_neg))) if user_neg else []):
        c = np.zeros(CLIP, np.float32)
        seg = a[-CLIP:]
        c[CLIP - len(seg):] += seg
        add(c, 0, -1)
    log(step='extraits', positifs=int(sum(y)), negatifs=len(y) - int(sum(y)))

    # --- empreintes vocales
    from openwakeword.utils import AudioFeatures
    af = AudioFeatures(str(WAKE / 'melspectrogram.onnx'), str(WAKE / 'embedding_model.onnx'), ncpu=int(os.environ.get('JARVIS_THREADS') or os.cpu_count() or 1))
    Xa = np.stack(X)
    feats = []
    for i in range(0, len(Xa), 128):
        feats.append(af.embed_clips(Xa[i:i + 128], batch_size=128)[:, -16:, :])
        log(step='empreintes', fait=min(i + 128, len(Xa)), total=len(Xa))
    F = np.concatenate(feats).reshape(len(Xa), -1).astype(np.float32)
    y = np.array(y); grp = np.array(grp)

    # --- apprentissage
    from sklearn.neural_network import MLPClassifier
    mu, sd = F.mean(0), F.std(0) + 1e-6
    Fn = (F - mu) / sd

    def fit(Fx, yx):
        w = np.where(yx == 1, (yx == 0).sum() / max(1, (yx == 1).sum()), 1.0)
        idx = np.repeat(np.arange(len(yx)), np.round(w).astype(int).clip(1, 10))
        clf = MLPClassifier(hidden_layer_sizes=(128, 64) if BIG else (64, 32), alpha=1e-3, max_iter=150 if BIG else 60,
                            early_stopping=True, random_state=0)
        clf.fit(Fx[idx], yx[idx])
        return clf

    # validation : des voix jamais vues pendant l'apprentissage
    te = ((grp >= 0) & (grp < 10000) & (grp % 7 == 0)) | ((grp == -1) & (np.random.rand(len(grp)) < 0.15))
    clf = fit(Fn[~te], y[~te])
    p = clf.predict_proba(Fn[te])[:, 1]
    detect = float(((p >= 0.8) & (y[te] == 1)).sum() / max(1, (y[te] == 1).sum()))
    log(step='validation', detectes=round(detect, 3))

    # « négatifs difficiles » : on écoute de longues paroles sans « Jarvis » comme en vrai (flux continu),
    # on garde tout ce qui a trompé le détecteur, et on réapprend avec. Deux tours.
    minutes = 4 if QUICK else 90 if BIG else 20
    mine = stream_windows(af, make_stream(random.Random(7), speech, near, room, user_neg, minutes))
    held = make_stream(random.Random(8), speech, near, room, [], 2 if QUICK else 20 if BIG else 6)
    held_w = stream_windows(af, held)
    log(step='ecoute', minutes=minutes, fenetres=len(mine))
    Xall, yall = Fn, y
    clf = fit(Xall, yall)
    for rnd_i in range(4 if BIG else 2):
        pm = clf.predict_proba((mine - mu) / sd)[:, 1]
        hard = mine[pm >= 0.2]
        easy = mine[np.random.rand(len(mine)) < 0.05]
        Xall = np.concatenate([Xall, (hard - mu) / sd, (hard - mu) / sd, (easy - mu) / sd])
        yall = np.concatenate([yall, np.zeros(2 * len(hard) + len(easy), int)])
        clf = fit(Xall, yall)
        log(step='negatifs_difficiles', tour=rnd_i + 1, trouves=int(len(hard)))
    ph = clf.predict_proba((held_w - mu) / sd)[:, 1]
    held_min = len(held) / SR / 60
    fa = {str(t): round(count_triggers(ph, t) / held_min * 60, 1) for t in (0.7, 0.8, 0.9)}
    pv = clf.predict_proba(Fn[te])[:, 1]
    res = {str(t): round(float(((pv >= t) & (y[te] == 1)).sum() / max(1, (y[te] == 1).sum())), 3) for t in (0.7, 0.8, 0.9)}
    log(step='resultat', detectes=res, fausses_alertes_par_heure_de_paroles=fa)
    out = WAKE / 'jarvis.npz'
    tmp = WAKE / 'jarvis.tmp.npz'
    np.savez(tmp, mu=mu, sd=sd, **{f'W{i}': W for i, W in enumerate(clf.coefs_)},
             **{f'b{i}': b for i, b in enumerate(clf.intercepts_)},
             meta=np.array(json.dumps({'date': time.strftime('%Y-%m-%d %H:%M'), 'voix': len(synth.fr) + len(synth.en),
                                       'intensif': BIG,
                                       'jarvis_utilisateur': len(user_pos), 'refus': len(user_neg),
                                       'detectes': res, 'fausses_alertes_h': fa})))
    os.replace(tmp, out)
    log(step='fini', fichier=str(out), duree_s=int(time.time() - t0))


if __name__ == '__main__':
    main()
