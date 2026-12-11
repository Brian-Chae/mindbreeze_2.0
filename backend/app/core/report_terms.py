"""회원 리포트의 심박 변이도 표시명. 키는 실제 산출한 지표와 일치해야 한다."""

HRV_NAME = {key: f"심박 변이도({key.upper()})" for key in ("rmssd", "sdnn")}


def strip_official_terms(text: str) -> str:
    """공식 표시명 밖의 약어·금지어는 검사 대상에 남긴다."""
    for label in HRV_NAME.values():
        text = text.replace(label, "")
    return text
