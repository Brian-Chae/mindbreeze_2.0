"""회원 리포트(v1·v2) 공통 용어 — RMSSD 공식 표시명의 단일 출처.

표시명에 약어를 괄호로 덧붙이므로 큰 글씨의 '전문 약어 금지' 검사는 이 표시명에 한해 예외로 둔다(`strip_official_terms`).
SDNN 은 별개 지표라 여기서 다루지 않는다.
"""

from __future__ import annotations

RMSSD_NAME = "심장의 불규칙성(RMSSD)"
# 괄호 앞 한글명의 받침과 무관하게 대안 표시명도 같은 문장에 넣을 수 있다.
RMSSD_TOPIC = f"{RMSSD_NAME} 지표는"


def strip_official_terms(text: str) -> str:
    """공식 표시명 밖에 있는 금지 표현은 그대로 검사한다."""
    return text.replace(RMSSD_NAME, "")
