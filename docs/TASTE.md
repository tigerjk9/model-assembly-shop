# 맛보기의 탐지 모델

2026-12-25 (KST). `taste.html`('맛보기: 남이 가르친 기계')이 쓰는 탐지 모델을 어디서 가져와 어떻게 바꿔 실었는지, 원본과 얼마나 다른지 적는다.

## 무엇을 실었나

- 모델: COCO-SSD 의 `lite_mobilenet_v2` (SSDLite MobileNetV2, 물건 80가지). Copyright Google LLC, Apache License 2.0. 전문은 `lib/LICENSE-coco-ssd.txt`.
- 원본 주소: `https://storage.googleapis.com/tfjs-models/savedmodel/ssdlite_mobilenet_v2/` (tensorflow/tfjs-models 의 `@tensorflow-models/coco-ssd` 2.2.3 이 `base: 'lite_mobilenet_v2'` 일 때 받는 파일. 2018-09-05 에 올라온 것)
- 바꾼 것: 실수 가중치를 32비트에서 16비트(float16)로 줄이고, 조각을 5개에서 3개로 다시 나눴다. 정수 가중치와 그래프는 그대로다. 18,561,843바이트 → 9,268,632바이트.
- 계산: 공식 꾸러미를 싣지 않고 `js/detect.js` 가 직접 돌린다. 그래프 안의 크기 맞추기 고리(`Preprocessor`)를 건너뛰고 300×300 으로 줄인 그림을 `Preprocessor/sub` 에 넣으며,
  점수 고르기와 겹친 상자 걷어 내기는 자바스크립트로 한다. 그래서 한 장을 한 번에 계산하고(`execute`), 계산 장치를 바꾸지 않는다.

### 원본 파일 (sha256)

| 파일 | 바이트 | sha256 |
|---|---|---|
| `model.json` | 527,315 | `3770b2528339b1e3340cb74360e1e40401816b009779aeb8d0cce3a4353ea3a9` |
| `group1-shard1of5` | 4,194,304 | `0e7af0f713e98521252321f7f84892c31cefccccec3ac64c84e5065b75ed5646` |
| `group1-shard2of5` | 4,194,304 | `74cc6cfc2c4510c9cd81b8ad4cebf6f6a8f305119bb365ce0eb96276da38519a` |
| `group1-shard3of5` | 4,194,304 | `50383033f893eae136392a403e8f70ade5efd90867df5695c4ca5ac640e14f38` |
| `group1-shard4of5` | 4,194,304 | `d856dc534c780068bbf6c666ce1516df2c8433d87578aa31fcdf197de7058cc2` |
| `group1-shard5of5` | 1,257,312 | `3d356f1fb6dfca6af78c56db34d9326706d0196e303f9de6b04f236ca79ed309` |

### 실은 파일 `lib/coco-ssd/` (sha256)

| 파일 | 바이트 | sha256 |
|---|---|---|
| `model.json` | 251,304 | `20d535af3610675e748ae1beb2fa6946131063643e11e3974524c7ac1bd33381` |
| `group1-shard1of3.bin` | 4,194,304 | `85c16e9065b1367d074ebfc66b8b8a8b6c5c13737f8983783f1f22156e0b2933` |
| `group1-shard2of3.bin` | 4,194,304 | `b07841819296d4bcfc1c6ccef4dd1ab96b4881e0a4e5874a5f3b02b1b9b80fa6` |
| `group1-shard3of3.bin` | 628,720 | `37312b944bd0a8d8b37adf9cd38bbd742b097209ebae522a6347fc6c24ac7f34` |

단위 시험(`test/taste.test.mjs`)이 실린 파일의 해시가 이 표와 같은지 본다.

## 다시 만드는 법

```
mkdir orig && cd orig
for f in model.json group1-shard1of5 group1-shard2of5 group1-shard3of5 group1-shard4of5 group1-shard5of5; do
  curl -fsSLO https://storage.googleapis.com/tfjs-models/savedmodel/ssdlite_mobilenet_v2/$f
done
cd ..
python3 tools/quantize_f16.py orig lib/coco-ssd   # numpy 필요. 같은 입력이면 같은 파일이 나온다
node tools/check_f16.mjs orig                     # 원본과 견준다(폴더를 안 주면 스스로 받는다)
```

## 원본과의 차이

두 번 쟀다.

1. 기술 검증 때(2026-12-25): 과일 사진 20장과 직접 그린 그림 6장, 모두 26장. 사진은 저장소에 싣지 않았다.

| 기준 점수 | 상자 수(원본 / 실은 것) | 이름이 다른 상자 | 점수 차 최대 | 상자 자리 차 최대(그림 크기에 대한 비율) |
|---|---|---|---|---|
| 0.5 (화면이 쓰는 기준) | 51 / 51 | 0 | 0.010960 | 0.001036 |
| 0.3 | 66 / 66 | 0 | 0.010960 | 0.003625 |

2. 저장소의 그린 그림 9장(`test/fixtures/*.png`)으로 `node tools/check_f16.mjs` (누구나 다시 돌릴 수 있다):

| 기준 점수 | 상자 수(원본 / 실은 것) | 이름이 다른 상자 | 점수 차 최대 | 상자 자리 차 최대 |
|---|---|---|---|---|
| 0.5 | 4 / 4 | 0 | 0.000920 | 0.001152 |
| 0.3 | 5 / 5 | 0 | 0.018109 | 0.001152 |

화면에는 점수를 1% 단위로 적으므로 "컵 87%"가 "컵 86%"나 "컵 88%"로 보일 수 있는 정도다. 기준(50%) 바로 곁의 상자는 원본과 달리 뜨거나 안 뜰 수 있다.
0.3 에서 가장 크게 다른 것은 그린 오렌지를 '꽃병'이라고 부른 상자(원본 0.339, 실은 것 0.357)로, 화면 기준 아래라 그려지지 않는다.

`js/detect.js` 의 계산은 원본 가중치로 공식 꾸러미 2.2.3 과 견줬다(그림 26장 × 기준 0.5·0.3·상자 2개 제한 × 모델 3종과 cpu, 상자 614개): 상자 수, 이름, 점수, 자리 모두 차이 0.

## 속도와 용량 (이 컨테이너, 그래픽 장치 없이 소프트웨어 WebGL)

- 받는 양: 9.27MB(조각 3개와 model.json). 맛보기를 열 때에만 받고, `vercel.json` 의 `/lib/` 캐시 규칙(하루)이 걸린다. 들머리와 실행기는 받지 않는다(시험으로 확인).
- 불러오기부터 첫 계산 준비까지 7~10초, 한 장에 약 0.6초(cpu 로 떨어지면 약 2.3초). 실제 기기의 속도는 재지 못했다.
- 계산하는 동안 텐서 수는 늘지 않고, 끄면 불러오기 전과 같다.

## 이 모델이 그린 그림을 읽는 모습 (시험이 기대는 사실)

- `things.png`(벽시계와 정지 표지판): 정지 표지판 100%, 시계 99%. 가짜 카메라와 사진 시험에 쓴다.
- `apple.png`(그린 사과): '꽃병 90%'. 아는 이름 중 하나로 잘못 부르는 예로 시험에 쓴다.
- `gray-paper.png`, `blue.png`, `empty-room.png`, `left-bright.png`, `orange-circle.png`: 아무것도 찾지 않는다.
- `person.png`(그린 사람 모양): 사람으로 읽지 않는다('정지 표지판 92%'). 사람 탐지는 확인하지 못했다(사람 사진을 쓰지 않는다).

## 확인하지 못한 것

- 사람이 카메라에 들어왔을 때의 '사람' 상자(사람 사진과 영상을 쓰지 않아 시험하지 않았다).
- 실제 휴대폰, 태블릿, 크롬북에서의 속도와 뒷카메라 고르기, 아이폰 사파리.
- 교실의 실제 물건(컵, 책, 가위, 의자)을 얼마나 잘 찾는지. 과일 사진 20장에서는 이름을 모두 맞혔다.
- 가중치만 따로 적은 라이선스 문서는 찾지 못했다. tfjs-models 저장소의 Apache 2.0 을 따랐다.
