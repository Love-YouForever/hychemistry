"""Structured chemistry learning content.

Builds on the two data sources already shipped with the project:
- ``periodic_table_enriched.json``  (119 elements, rich numeric/category data)
- ``交互式元素周期表/description/*.txt``  (Chinese narrative article per element)

Exposes:
- roadmap(): chapters grouped by period, each listing element "levels"
- element(symbol): full knowledge card (basic data + Chinese article + quiz)
- quiz_for(element): deterministic self-test questions derived from real data
"""
from __future__ import annotations

import json
import random
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent / "pages" / "Periodic_Table"
DATA_FILE = BASE / "periodic_table_data" / "periodic_table_enriched.json"
DESC_DIR = BASE / "交互式元素周期表" / "description"

ZH = {
    "H": "氢", "He": "氦", "Li": "锂", "Be": "铍", "B": "硼", "C": "碳", "N": "氮", "O": "氧",
    "F": "氟", "Ne": "氖", "Na": "钠", "Mg": "镁", "Al": "铝", "Si": "硅", "P": "磷", "S": "硫",
    "Cl": "氯", "Ar": "氩", "K": "钾", "Ca": "钙", "Sc": "钪", "Ti": "钛", "V": "钒", "Cr": "铬",
    "Mn": "锰", "Fe": "铁", "Co": "钴", "Ni": "镍", "Cu": "铜", "Zn": "锌", "Ga": "镓", "Ge": "锗",
    "As": "砷", "Se": "硒", "Br": "溴", "Kr": "氪", "Rb": "铷", "Sr": "锶", "Y": "钇", "Zr": "锆",
    "Nb": "铌", "Mo": "钼", "Tc": "锝", "Ru": "钌", "Rh": "铑", "Pd": "钯", "Ag": "银", "Cd": "镉",
    "In": "铟", "Sn": "锡", "Sb": "锑", "Te": "碲", "I": "碘", "Xe": "氙", "Cs": "铯", "Ba": "钡",
    "La": "镧", "Ce": "铈", "Pr": "镨", "Nd": "钕", "Pm": "钷", "Sm": "钐", "Eu": "铕", "Gd": "钆",
    "Tb": "铽", "Dy": "镝", "Ho": "钬", "Er": "铒", "Tm": "铥", "Yb": "镱", "Lu": "镥", "Hf": "铪",
    "Ta": "钽", "W": "钨", "Re": "铼", "Os": "锇", "Ir": "铱", "Pt": "铂", "Au": "金", "Hg": "汞",
    "Tl": "铊", "Pb": "铅", "Bi": "铋", "Po": "钋", "At": "砹", "Rn": "氡", "Fr": "钫", "Ra": "镭",
    "Ac": "锕", "Th": "钍", "Pa": "镤", "U": "铀", "Np": "镎", "Pu": "钚", "Am": "镅", "Cm": "锔",
    "Bk": "锫", "Cf": "锎", "Es": "锿", "Fm": "镄", "Md": "钔", "No": "锘", "Lr": "铹", "Rf": "鑪",
    "Db": "𬭊", "Sg": "𬭳", "Bh": "𬭛", "Hs": "𬭶", "Mt": "鿏", "Ds": "鐽", "Rg": "錀", "Cn": "鎶",
    "Nh": "鉨", "Fl": "鈇", "Mc": "鏌", "Lv": "鉝", "Ts": "鿬", "Og": "鿫",
}

CATEGORY_ZH = {
    "alkali metal": "碱金属", "alkaline earth metal": "碱土金属",
    "transition metal": "过渡金属", "post-transition metal": "主族金属",
    "metalloid": "类金属", "diatomic nonmetal": "双原子非金属",
    "polyatomic nonmetal": "多原子非金属", "noble gas": "稀有气体",
    "lanthanide": "镧系元素", "actinide": "锕系元素",
}
PHASE_ZH = {"Gas": "气态", "Liquid": "液态", "Solid": "固态"}

PERIOD_TITLE = {
    1: "第 1 周期 · 氢与氦",
    2: "第 2 周期 · 主族元素初探",
    3: "第 3 周期 · 常见金属与非金属",
    4: "第 4 周期 · 过渡金属登场",
    5: "第 5 周期 · 过渡金属进阶",
    6: "第 6 周期 · 镧系与重金属",
    7: "第 7 周期 · 锕系与超重元素",
}

_cache = None


def _elements():
    global _cache
    if _cache is None:
        with DATA_FILE.open("r", encoding="utf-8") as f:
            _cache = json.load(f)["elements"]
    return _cache


def _by_symbol(symbol):
    s = (symbol or "").strip()
    for e in _elements():
        if e["symbol"] == s:
            return e
    return None


def _brief(e):
    return {
        "symbol": e["symbol"],
        "name_zh": ZH.get(e["symbol"], e["name"]),
        "name_en": e["name"],
        "number": e["number"],
        "period": e.get("period"),
        "group": e.get("group"),
        "category": CATEGORY_ZH.get(e.get("category", ""), e.get("category", "")),
        "phase": PHASE_ZH.get(e.get("phase", ""), e.get("phase", "")),
        "color": e.get("cpk-hex") or "",
    }


def roadmap():
    chapters = {}
    for e in _elements():
        p = e.get("period") or 0
        chapters.setdefault(p, []).append(_brief(e))
    out = []
    for p in sorted(chapters):
        els = sorted(chapters[p], key=lambda x: x["number"])
        out.append({
            "period": p,
            "title": PERIOD_TITLE.get(p, f"第 {p} 周期"),
            "count": len(els),
            "elements": els,
        })
    return {"ok": True, "chapters": out, "total": len(_elements())}


def _article(name_zh):
    if not name_zh:
        return ""
    fp = DESC_DIR / f"{name_zh}.txt"
    if fp.is_file():
        try:
            return fp.read_text(encoding="utf-8").strip()
        except OSError:
            return ""
    return ""


def quiz_for(e):
    rng = random.Random(e["number"])
    others = [x for x in _elements() if x["symbol"] != e["symbol"]]
    zh = ZH.get(e["symbol"], e["name"])

    def pick(field, correct, fmt=lambda v: v):
        pool = []
        seen = {fmt(correct)}
        while len(pool) < 3:
            cand = fmt(field(rng.choice(others)))
            if cand not in seen and cand not in ("", None):
                seen.add(cand)
                pool.append(cand)
        opts = pool + [fmt(correct)]
        rng.shuffle(opts)
        return opts, opts.index(fmt(correct))

    questions = []
    # Q1 symbol
    opts, ans = pick(lambda x: x["symbol"], e["symbol"])
    questions.append({"q": f"元素「{zh}」的元素符号是？", "options": opts, "answer": ans,
                      "explain": f"{zh}的元素符号是 {e['symbol']}。"})
    # Q2 atomic number
    opts, ans = pick(lambda x: x["number"], e["number"], fmt=str)
    questions.append({"q": f"「{zh}」的原子序数是多少？", "options": opts, "answer": ans,
                      "explain": f"{zh}的原子序数为 {e['number']}，即核内质子数。"})
    # Q3 period
    opts, ans = pick(lambda x: x.get("period"), e.get("period"), fmt=lambda v: f"第 {v} 周期")
    questions.append({"q": f"「{zh}」位于元素周期表的哪个周期？", "options": opts, "answer": ans,
                      "explain": f"{zh}位于第 {e.get('period')} 周期。"})
    # Q4 category
    cat = CATEGORY_ZH.get(e.get("category", ""), e.get("category", ""))
    cats = list(dict.fromkeys(CATEGORY_ZH.values()))
    pool = [c for c in cats if c != cat]
    rng.shuffle(pool)
    opts = pool[:3] + [cat]
    rng.shuffle(opts)
    questions.append({"q": f"「{zh}」属于下列哪一类元素？", "options": opts, "answer": opts.index(cat),
                      "explain": f"{zh}属于{cat}。"})
    # Q5 phase
    phase = PHASE_ZH.get(e.get("phase", ""), e.get("phase", ""))
    pool = [p for p in ("固态", "液态", "气态") if p != phase]
    opts = pool + [phase]
    rng.shuffle(opts)
    questions.append({"q": f"常温常压下，「{zh}」单质通常呈什么状态？", "options": opts, "answer": opts.index(phase),
                      "explain": f"常温常压下 {zh} 通常呈{phase}。"})
    return questions


def element(symbol):
    e = _by_symbol(symbol)
    if not e:
        return {"ok": False, "error": "未找到该元素"}
    zh = ZH.get(e["symbol"], e["name"])
    card = _brief(e)
    card.update({
        "atomic_mass": e.get("atomic_mass"),
        "density": e.get("density"),
        "melt": e.get("melt"),
        "boil": e.get("boil"),
        "electron_configuration": e.get("electron_configuration_semantic") or e.get("electron_configuration"),
        "discovered_by": e.get("discovered_by") or "",
        "summary_en": e.get("summary") or "",
        "article": _article(zh),
        "quiz": quiz_for(e),
    })
    return {"ok": True, "element": card}
