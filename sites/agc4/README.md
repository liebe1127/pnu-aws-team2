# 스마트팜 데모 현장 (agc4)
- 데이터: 4th Autonomous Greenhouse Challenge 시계열 (Wageningen University & Research, Bleiswijk, 2024) — https://data.4tu.nl/datasets/fa102772-32db-4b30-bace-12f2016722ce/1 · **CC BY 4.0**
  Maree, Zhang, van Marrewijk, de Zwart, Bijlaard, Hemming. *Autonomous Greenhouse Cultivation of Dwarf Tomato: Performance Evaluation of Intelligent Algorithms for multiple-sensor feedback.*
- 변환: `python data_prep/sites/agc4.py` (원본은 data_prep/raw/agc4, git 제외) → `data/` 표준 CSV. 규칙은 변환기 머리말.
- 값: m²당 Wh(조명 전기·온수 난방), 1시간 합. 칸마다 다른 AI 제어 전략 → '이상'은 장애가 아니라 전략 차이일 수 있음.
- 도면: `plans/floor1.png` 는 **가상 배치**(실제 온실 배치 아님).
