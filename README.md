# 도곽 프로 (DWG / DXF 자동 도곽 & 판금 표제란 출력기)

CAD 프로그램(AutoCAD 등) 없이 **지저분한 DWG / DXF 도면**을 불러와 도형을 클릭하고, A4/A3 도곽·판금 표제란·주석란을 자동 생성하여 **벡터 PDF 저장 및 인쇄**까지 한 번에 처리하는 웹 애플리케이션입니다.

- **웹 배포 (Netlify 정적 호스팅)**: 서버 없이 브라우저에서 직접 동작합니다 (`DWG`는 LibreDWG WebAssembly, `DXF`는 한글 EUC-KR/UTF-8 지원 내장 파서로 클라이언트에서 안전하게 처리 — 도면 파일이 외부 서버로 업로드되지 않습니다).
- **로컬 실행 (Windows `start.bat`)**: 설치된 `ODAFileConverter` + Python(`ezdxf`, `matplotlib`) 백엔드가 자동 연결되어 초대용량 DWG 변환 및 직접 PDF 파일 다운로드를 지원합니다.

## 주요 기능

1. **DWG / DXF 불러오기**: 파일 버튼 또는 드래그&드롭 (`🧪 샘플 도면` 내장)
2. **도형 클릭 → A4 / A3 자동 도곽 생성 (`1`)**: 용지 크기·방향·최대 맞춤 축척 자동 계산 + `✨ 전체 자동 도곽`
3. **근접 형상 컨트롤 — 합치기(`2`) / 떨구기(`3`) / 새 도곽 분리(`4`)**: 근접 허용 거리 슬라이더, 세부 덩어리 분리, `Ctrl+Z` 실행 취소
4. **판금/가공 표제란 & 주석란 자동 추출**: 프로젝트, 품번, 품명, 재질(`GI/CR/SUS/AL/MDF`), 두께(`1.2T` 등), 수량, 표면처리/도장, 가공 주석(스탠드볼트·버링탭·용접·도장마스킹 등) 자동 기입 + 원클릭 표준 주석 프리셋
5. **고해상도 벡터 출력 & DXF 저장**: 형상(검정 굵게) · 치수선(파랑) · 가공 주석(진빨강 Bold + 흰색 마스크) 시각 분리, 다중 페이지 인쇄/PDF 저장 및 정리된 도곽 DXF 저장

## Netlify 배포 방법

저장소 루트에 [`netlify.toml`](netlify.toml)이 포함되어 있어 별도 빌드 설정 없이 바로 배포됩니다.

1. [Netlify](https://app.netlify.com) 로그인 → **Add new site** → **Import an existing project** → **GitHub** 선택
2. 저장소 `salang3528/plotter` 선택
3. 설정 확인 (자동 감지됨):
   - **Base directory**: *(비워둠)*
   - **Build command**: *(비워둠)*
   - **Publish directory**: `static`
4. **Deploy site** 클릭 → 완료!

## 로컬(Windows) 실행 방법

```powershell
start.bat
# 또는
python server.py
```
브라우저에서 `http://127.0.0.1:8765`가 자동으로 열립니다.
