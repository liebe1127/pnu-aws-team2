# 이미지 생성 프롬프트

2026-11-20 · 내장 `image_gen` 사용. CLI/API 키 방식은 사용하지 않음.
최종 PNG는 원본 비율을 유지해 1440×1000 캔버스로 내보냈다. 크기 정보는 [image-export.json](image-export.json).
화면의 곡선·지도 점·trace 단계명은 시각 표현 예시이며 실제 데이터/실행 로그를 재현한 것이 아니다.

## A · 밝은 브리핑

```text
Use case: ui-mockup
Asset type: a high fidelity desktop web application design screenshot, exactly 1440×1000 pixels, full bleed, no browser frame or device.
Primary request: Design direction A for a Korean campus energy AI dashboard. This is a practical facility manager workspace for a 7-minute hackathon demo. Elegant light interface, restrained contemporary enterprise design, exceptionally legible Korean UI. All visible text Korean except actual building names and kWh / SQL / AI. Typography Noto Sans KR, numbers tabular. White surfaces #FFFFFF on background #F5F7FA, ink #172B4D, secondary #526174, accent #007F7B, red alert #B42318, amber caution #8A5700, green normal #237A50. Crisp fine borders #D8E0EA, 8–12px corners, almost no shadow, no gradients or decoration.
Composition: thin left navigation 196px wide, header 64px, central analysis column 884px, right evidence rail 280px with generous 24px spacing. Everything fits inside 1440×1000, no cropping. Header brand “캠퍼스 에너지”, two clearly visible tabs “캠퍼스” selected and “부산대 정문 상권”. Left rail shows “오늘의 브리핑”, “내 대시보드”, saved item “Stewart 냉수 점검”, and compact data quality “데이터 통합 현황 · 3,017,568행 · 63개 건물”.
Main title at top: “오늘 볼 이상 3건”. Small context: “BDG2 · Bull · 기준일 2017.12.18”, “분석 기간 12.11–12.17”. A short quiet tinted briefing states “Stewart 냉수 사용을 먼저 확인하세요.” and “기온이 내려갔지만 예상보다 143.9% 더 사용했습니다.”
Underneath main column show a concise horizontal incident list with three equal text rows or compact columns (do not make oversized marketing tiles): “01 Stewart · 냉수 +143.9%”, “02 Miguel · 증기 +61.5%”, “03 Delia · 전기 +16.8%”. Stewart row selected with restrained left accent. Show caption “우선 확인 3건 · 전체 63개 건물 중”.
Dominant panel is “Stewart 냉수 · 실제와 예상”. Top line has large red “+143.9%” and clear figures “실제 132,848 kWh”, “예상 54,460 kWh”. Beneath is a clean wide time series line chart: teal solid actual, grey dashed expected, shaded red anomaly interval on right marked “이상 구간”. Label unit kWh, dates 11.13, 11.20, 11.27, 12.04, 12.11, 12.17. Keep curve recognizable as fluctuating usage; do not make claims from exact unprovided daily values. Footnote in small readable text “곡선은 표현 예시”.
Below chart a compact horizontal two-column detail strip: left “확인된 사실” with “같은 기간 평균 기온 15.9°C → 10.7°C”; right “원인 후보” with “냉동기 운전 일정 · 밸브 상태” and “설비 데이터가 없어 원인은 미확인”. This distinction must be visible.
Right evidence rail is “AI가 한 일”, “브리핑 기록 · 3단계 · 25.7초”, a three-step vertical audit timeline “질문 범위 확인”, “데이터 집계”, “결과와 차트 구성”, a compact “SQL 보기” disclosure. Do not invent any SQL or per-step milliseconds. A separate compact “캠퍼스 전체 상태” module shows “이상 13 · 주의 9 · 정상 41” with simple colored marks and small schematic scatterplot labeled “가상 배치 · 실제 지도 아님”. Label only Stewart in this tiny map.
Near bottom show “이 질문을 대시보드에 고정할까요?” with small “고정” button, two short follow-up chips “언제부터 늘었어?” and “비슷한 건물과 비교해 줘”. A prominent 60px high composer visible at bottom, placeholder “Stewart 냉수 사용이 왜 늘었어?”, teal button “질문하기”. Small bottom caption “디자인 시안 · 수치는 제공 자료 기준”.
Style: polished serious operational product, measured white space, readable 14–16px body and 32px key metric, hierarchy through scale not excessive cards. No giant decorative map, no 3D, no glass, no purple gradients, no marketing copy. Render Korean spelling accurately.
```

## B · 다크 조사 작업대

```text
Use case: ui-mockup
Asset type: high fidelity desktop energy analytics web app design, 1440×1000 pixels, no browser frame.
Primary request: Direction B, a dark investigation workbench for the Korean campus and district energy AI dashboard. This MUST be structurally different from a light briefing dashboard: chart-first central stage, left incident queue, right conversation/evidence panel, top horizontal navigation. No wide permanent brand sidebar.
Style: refined technical analysis tool; charcoal navy background #111923, raised surface #1A2634, border #334455, near-white text #EDF3FA, secondary #A5B5C6, cool blue accent #73B7FF, actual chart teal #52D4BC, alarm salmon #FF8D80, amber #E8B65C, calm green #79C99B. Noto Sans KR. Precise typography, minimal thin grid lines, 8px corners, no neon glows or decorative gradients.
Layout: 64px full-width header showing brand “캠퍼스 에너지”, tabs “캠퍼스” selected, “부산대 정문 상권”, right small “내 대시보드”. Under header contextual bar “BDG2 · Bull · 기준일 2017.12.18” and “분석 기간 12.11–12.17”. Three clearly divided panes: left 252px incident queue, central ~784px visualization area, right ~348px investigation panel. 20px gutters.
Left pane heading “우선 확인 3건”. A selected incident “Stewart” “냉수” with large “+143.9%” and pill “이상”. Below two compact unselected incidents “Miguel · 증기” “+61.5%”, “Delia · 전기” “+16.8%”. Below thin separator and “캠퍼스 전체 63개”, three tiny indicators “이상 13”, “주의 9”, “정상 41”. Small saved investigation entry “Stewart 냉수 점검”. Do not use a huge map.
Central pane title “Stewart 냉수 사용 조사”, secondary “예상보다 얼마나 더 썼나”. Metric strip “실제 132,848 kWh” “예상 54,460 kWh” and salmon “+143.9%”. Large wide line chart with clear legend “실제” teal solid line, “예상” grey dashed line, right red translucent anomaly region labeled “이상 구간”. X axis 11.13, 11.20, 11.27, 12.04, 12.11, 12.17; Y axis kWh. Carefully controlled grid density, chart takes center of attention, exact line values are illustrative, show “곡선은 표현 예시”.
Below chart, two medium panels: left “시간대별 패턴” with two simple curves and caption “표현 예시 · 원자료 확인 필요”; right “확인된 사실 / 원인 후보”, “기온 15.9°C → 10.7°C”, “냉동기 운전 일정 확인”, “설비 데이터가 없어 원인은 미확인”.
Right pane: title “AI 조사”, user bubble “Stewart 왜 많이 썼어?”, assistant explanation “기온이 내려갔지만 냉수 사용은 예상보다 143.9% 많았습니다.” Below heading “AI가 한 일”, compact three-step timeline and “브리핑 기록 · 3단계 · 25.7초”, step labels “범위 확인”, “데이터 집계”, “차트 구성”, disclosure “SQL 보기”. No invented SQL or millisecond values. Two stacked follow-up chips “이상 구간 자세히”, “비슷한 건물과 비교”. A compact prompt “반복 질문을 고정할까요?” with “고정” button. Composer anchored at bottom of right panel with visible Korean question “다음 질문을 입력하세요” and blue arrow button. Small data status bottom left “통합 3,017,568행”.
Everything fits the 1440×1000 frame. Calm, readable, tool-like visual hierarchy. All UI Korean. Body 14–16px, title 26px, metric 32px. Footer “디자인 시안 · 수치는 제공 자료 기준”. Avoid white cards, landing page layouts, sci-fi effects, English lorem ipsum, invented savings.
```

## A · 상권

```text
Use case: ui-mockup
Asset type: polished 1440×1000 desktop web application screenshot for the recommended light direction A, district tab. No browser frame.
Primary request: Korean “부산대 정문 상권” energy AI dashboard. Match a light facility-management interface with white #FFFFFF surfaces, #F5F7FA background, #172B4D navy text, #526174 secondary text, #007F7B teal accent, #B42318 red anomaly, #8A5700 warning, #237A50 green. Noto Sans KR. Restrained 8–12px radius, thin grey dividers, no excessive shadows, no gradients or pictures. All text clear Korean.
Structure: 196px thin left navigation, 64px top header. Brand “캠퍼스 에너지”. Top tabs “캠퍼스” inactive and “부산대 정문 상권” selected. Sidebar “상권 브리핑”, “내 대시보드”, saved item “방학 전력 점검”. Sidebar data source badges “상가 2026.09”, “승하차 2026.01–09”, “전력 월별”, small “기간·대상은 데이터별로 다름”.
Main header “방학, 사람이 줄어도 전기는 늘었습니다” and concise AI briefing “같은 업종 이웃보다 증가폭이 큰 건물을 먼저 점검하세요.” A visible soft amber note “대기전력 의심 · 원인 확정 아님”.
Under heading show a horizontal KPI strip with THREE clearly labeled groups: “장전동 상가” big “2,764곳”; “부산대역 평일 하루 승하차” two big values “학기 34,544명” “방학 27,525명” with “−20.3%”; “전기 분석 대상” big “77개 건물” and sub “월별 자료 6개월 이상 · 캡처 기준”. Do not imply all 2,764 stores have metered energy.
Below at left center, a spacious map-like panel 700px wide, title “상권 위치와 점검 후보”. Important: draw an honest geographically schematic dot map on a plain pale coordinate plane, no invented street map or geographic accuracy claims. Scatter many small subdued teal dots, selected candidate a large outline red ring, three labelled red/amber candidate pins, clear legend. Label “실제 좌표 기반 보기 · 시안의 점 배치는 예시”. Two neutral location labels “부산대 정문” and “부산대역” may appear as orientation references only, with no fabricated scale bar, roads or satellite imagery. Main candidate label “장전동 293-167”. Two other labels “장전동 117-7”, “장전동 204-1”. Keep labels nonoverlapping. Small controls “전체 업종”, “점검 후보”. Small legend “일반 상가” teal dot, “주의” amber triangle, “의심” red ring. Do not show unexplained rings around every dot.
To right of map show a detailed selected-building panel “장전동 293-167” “소매 · 상가 5곳”. Large red “+44.9%p” with label “같은 업종 이웃보다 높은 증가폭”. Then compact two-bar comparison: “학기 563 kWh” and “방학 939 kWh”. Footer “월평균 전기 사용량”. Under it two neat facts “건물 방학 증감 +66.7%” and “업종 중앙값 +21.8%”. A careful note “방학은 냉난방 성수기와 겹칩니다.” and “현장 운전 일정 확인 필요”.
Bottom wide horizontal ranked table of three candidates, title “먼저 살펴볼 건물”. Korean headers “건물”, “업종”, “방학 증감”, “이웃 대비”. Rows “장전동 293-167 | 소매 | +66.7% | +44.9%p”, “장전동 117-7 | 과학·기술 | +65.9% | +35.7%p”, “장전동 204-1 | 과학·기술 | +65.5% | +35.2%p”. Avoid English field names.
Right bottom slim expandable evidence strip “AI가 한 일 · 학기·방학 비교 → 업종별 비교 → 후보 선정” with “SQL 보기”. Two concise chips near bottom “이 건물 월별로 보여 줘”, “같은 업종과 비교해 줘”. Visible full-width question input “방학 중 전력 낭비가 의심되는 건물은?” and teal “질문하기” button. A subtle “고정” action next to saved-question suggestion.
Fit all content within 1440×1000. Dashboard should look balanced and usable, no clipping at bottom. Heading 28px, KPI 30px, content 14–16px. Small footer “디자인 시안 · 지도 점 배치는 예시 · 원인 미확인”. This is layout exploration, not a claim of accurate cartography.
```

## 상권 수정 · 표기와 중립색

```text
Edit this existing Korean light district dashboard screenshot with only these precision corrections; preserve all layout, charts, numbers, colors other than the specific items, and all other Korean copy.
1. The top-right analysis count currently reads malformed Korean. Make it read exactly “77개 건물”, with a space before 건물 and all three Hangul syllables visible. Keep its supporting line “월별 자료 6개월 이상 · 캡처 기준”.
2. The “−20.3%” footfall badge is a neutral contextual change, not a success status. Change its pale green background to pale grey-blue #EEF2F7 and its green text to #526174.
3. The “업종 중앙값 +21.8%” figure is a neutral comparison baseline. Change only its green numeric text to #526174.
4. In the candidate table and the large selected building metric, every percentage-point unit must be exactly “%p”, never “%” or a degree sign. Preserve “+44.9%p”, “+35.7%p”, “+35.2%p”.
Do not repaint, crop, or redesign any other part. Keep the map disclaimer and all real-data quantities. Final desktop design target is 1440×1000.
```

## 상권 수정 · %와 %p

```text
Precise text correction only in this Korean dashboard screenshot. Preserve every existing pixel/layout/color except the following five unit suffixes, which are WRONG in the current image.
REMOVE the letter “p” from these five percentage values:
- right-hand detail panel under “건물 방학 증감”: correct value “+66.7%”
- right-hand detail panel under “업종 중앙값”: correct value “+21.8%”
- table, column “방학 증감”, row 1: correct value “+66.7%”
- table, column “방학 증감”, row 2: correct value “+65.9%”
- table, column “방학 증감”, row 3: correct value “+65.5%”
KEEP the letter p on the large “+44.9%p” difference above and KEEP all three values in table column “이웃 대비”: “+44.9%p”, “+35.7%p”, “+35.2%p”.
Reason: percentage change uses %, difference between two percentage changes uses %p. Do not apply a global unit replacement. Exactly five p letters must be removed, and the four correct %p occurrences must remain.
All other text, numbers, drawing, dimensions, neutral grey footfall badge and neutral grey comparison median must stay unchanged.
```


