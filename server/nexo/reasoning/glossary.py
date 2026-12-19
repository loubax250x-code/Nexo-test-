"""Petit dictionnaire FR -> EN du vocabulaire des images.

Oxygène (0,5 B) traduit mal certains mots (« phare », « vert », « pêcheur »…).
Avant la traduction, on repère les mots connus de la demande et on les donne
au modèle comme indices : la traduction devient beaucoup plus fiable.
"""
from __future__ import annotations

import re
import unicodedata
from typing import Dict, List, Tuple

_RAW = """
chat:cat chaton:kitten chien:dog chiot:puppy cheval:horse poney:pony vache:cow taureau:bull cochon:pig
mouton:sheep chevre:goat lapin:rabbit souris:mouse rat:rat renard:fox loup:wolf ours:bear panda:panda
lion:lion lionne:lioness tigre:tiger leopard:leopard guepard:cheetah elephant:elephant girafe:giraffe
zebre:zebra singe:monkey gorille:gorilla hibou:owl chouette:owl aigle:eagle faucon:falcon corbeau:raven
pigeon:pigeon moineau:sparrow perroquet:parrot pingouin:penguin manchot:penguin canard:duck cygne:swan
poule:hen coq:rooster poussin:chick oiseau:bird poisson:fish requin:shark baleine:whale dauphin:dolphin
pieuvre:octopus poulpe:octopus meduse:jellyfish crabe:crab tortue:turtle grenouille:frog serpent:snake
lezard:lizard crocodile:crocodile dinosaure:dinosaur dragon:dragon licorne:unicorn papillon:butterfly
abeille:bee fourmi:ant araignee:spider coccinelle:ladybug escargot:snail ecureuil:squirrel herisson:hedgehog
cerf:deer biche:doe hamster:hamster koala:koala kangourou:kangaroo chameau:camel phoque:seal loutre:otter
homme:man femme:woman garcon:boy fille:girl enfant:child bebe:baby vieillard:old man vieille:old woman
vieux:old jeune:young personne:person gens:people famille:family ami:friend roi:king reine:queen
prince:prince princesse:princess chevalier:knight sorcier:wizard sorciere:witch fee:fairy elfe:elf
robot:robot astronaute:astronaut pirate:pirate ninja:ninja samourai:samurai soldat:soldier policier:police officer
pompier:firefighter medecin:doctor cuisinier:cook chef:chef pecheur:fisherman agriculteur:farmer fermier:farmer
musicien:musician guitariste:guitarist danseuse:dancer danseur:dancer peintre:painter marin:sailor
viking:viking cowboy:cowboy clown:clown fantome:ghost vampire:vampire zombie:zombie monstre:monster
extraterrestre:alien super-heros:superhero heros:hero
maison:house cabane:cabin chalet:chalet chateau:castle tour:tower phare:lighthouse eglise:church
cathedrale:cathedral temple:temple pyramide:pyramid pont:bridge route:road rue:street ville:city
village:village immeuble:building gratte-ciel:skyscraper usine:factory ecole:school gare:train station
port:harbor marche:market jardin:garden parc:park ferme:farm moulin:windmill fontaine:fountain
statue:statue mur:wall porte:door fenetre:window toit:roof escalier:stairs chambre:bedroom cuisine:kitchen
salon:living room bibliotheque:library bureau:desk magasin:shop cafe:cafe restaurant:restaurant
mer:sea ocean:ocean plage:beach sable:sand vague:wave vagues:waves ile:island lac:lake riviere:river
fleuve:river cascade:waterfall montagne:mountain montagnes:mountains colline:hill volcan:volcano
foret:forest jungle:jungle desert:desert champ:field prairie:meadow vallee:valley grotte:cave
falaise:cliff rocher:rock pierre:stone neige:snow glace:ice glacier:glacier ciel:sky nuage:cloud
nuages:clouds soleil:sun lune:moon etoile:star etoiles:stars planete:planet espace:space galaxie:galaxy
arc-en-ciel:rainbow pluie:rain orage:storm eclair:lightning brouillard:fog vent:wind tempete:storm
arbre:tree arbres:trees fleur:flower fleurs:flowers rose:rose tulipe:tulip tournesol:sunflower
herbe:grass feuille:leaf feuilles:leaves sapin:fir tree palmier:palm tree cerisier:cherry tree chene:oak
champignon:mushroom cactus:cactus
voiture:car camion:truck bus:bus moto:motorcycle velo:bicycle train:train avion:airplane helicoptere:helicopter
bateau:boat voilier:sailboat navire:ship sous-marin:submarine fusee:rocket vaisseau:spaceship tracteur:tractor
montgolfiere:hot air balloon
livre:book table:table chaise:chair canape:sofa lit:bed lampe:lamp bougie:candle horloge:clock
miroir:mirror tasse:cup verre:glass bouteille:bottle assiette:plate couteau:knife epee:sword bouclier:shield
couronne:crown chapeau:hat casquette:cap lunettes:glasses robe:dress manteau:coat veste:jacket
echarpe:scarf chaussures:shoes bottes:boots sac:bag cle:key guitare:guitar piano:piano violon:violin
tambour:drum ballon:ball jouet:toy ordinateur:computer telephone:phone camera:camera appareil:camera
parapluie:umbrella valise:suitcase carte:map tresor:treasure coffre:chest bijou:jewel diamant:diamond
pomme:apple poire:pear banane:banana orange:orange fraise:strawberry fraises:strawberries cerise:cherry
cerises:cherries raisin:grapes citron:lemon pasteque:watermelon ananas:pineapple gateau:cake tarte:pie
pain:bread croissant:croissant fromage:cheese pizza:pizza burger:burger glace:ice cream chocolat:chocolate
bonbon:candy biscuit:cookie soupe:soup the:tea legumes:vegetables carotte:carrot tomate:tomato
rouge:red bleu:blue bleue:blue vert:green verte:green jaune:yellow noir:black noire:black blanc:white
blanche:white gris:gray grise:gray marron:brown brun:brown violet:purple violette:purple rose:pink
orange:orange dore:golden doree:golden argente:silver roux:ginger rousse:red-haired turquoise:turquoise
beige:beige
grand:big grande:big petit:small petite:small gros:big enorme:huge minuscule:tiny beau:beautiful
belle:beautiful joli:pretty jolie:pretty mignon:cute mignonne:cute heureux:happy triste:sad
effrayant:scary sombre:dark lumineux:bright lumineuse:bright ancien:ancient ancienne:ancient
moderne:modern futuriste:futuristic magique:magical mysterieux:mysterious mysterieuse:mysterious
abandonne:abandoned abandonnee:abandoned enneige:snowy enneigee:snowy
nuit:night jour:day matin:morning soir:evening crepuscule:dusk aube:dawn coucher:sunset lever:sunrise
hiver:winter ete:summer automne:autumn printemps:spring noel:christmas
peinture:painting dessin:drawing aquarelle:watercolor croquis:sketch photo:photo photographie:photograph
realiste:realistic portrait:portrait paysage:landscape affiche:poster
courir:running court:running vole:flying voler:flying nage:swimming nager:swimming dort:sleeping
dormir:sleeping mange:eating manger:eating lit:reading lire:reading joue:playing jouer:playing
danse:dancing marche:walking assis:sitting assise:sitting debout:standing chante:singing
"""


def _norm(word: str) -> str:
    w = unicodedata.normalize("NFD", word.lower())
    return "".join(c for c in w if unicodedata.category(c) != "Mn")


def _build() -> Dict[str, str]:
    out: Dict[str, str] = {}
    for item in _RAW.split():
        fr, _, en = item.partition(":")
        if fr and en:
            out.setdefault(_norm(fr), en.replace("_", " "))
    return out


WORDS = _build()
_TOKEN = re.compile(r"[a-zà-öø-ÿœæ\-]+", re.I)
# mots trop ambigus pour être donnés comme indice seuls
_AMBIGUOUS = {"lit", "court", "marche", "glace", "rose", "orange", "the", "port", "carte", "tour", "appareil"}


def hints(text: str, limit: int = 12) -> List[Tuple[str, str]]:
    found: List[Tuple[str, str]] = []
    seen = set()
    for raw in _TOKEN.findall(text or ""):
        w = _norm(raw.strip("-"))
        if len(w) < 3 or w in seen or w in _AMBIGUOUS:
            continue
        en = WORDS.get(w)
        if en is None and len(w) > 4 and w[-1] in "sx":
            en = WORDS.get(w[:-1])                 # pluriel simple
        if en and en != w:
            seen.add(w)
            found.append((raw.lower(), en))
        if len(found) >= limit:
            break
    return found


def fix_leftovers(english: str, found: List[Tuple[str, str]]) -> str:
    """Remplace les mots français restés tels quels dans la traduction."""
    out = english
    for fr, en in found:
        if len(fr) >= 4:
            out = re.sub(rf"\b{re.escape(fr)}\b", en, out, flags=re.I)
    return out
