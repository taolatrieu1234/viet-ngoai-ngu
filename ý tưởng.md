# Kế Hoạch Chi Tiết: Extension Chuyển Ngữ Giao Tiếp Thông Minh (Manifest V3 + Gemini Fallback)

## 1. Tổng quan & Mục tiêu dự án

- **Tên dự án (tạm đặt):** Luyện Viết Giao Tiếp – Gemini Smart Rewriter (`luyen-viet-giao-tiep`)
- **Nền tảng:** Chrome / Edge / Chromium Extension chuẩn **Manifest V3**
- **Mục tiêu cốt lõi:** Giúp người dùng gõ tiếng Việt tự nhiên ở bất kỳ ô nhập liệu nào trên trình duyệt, chỉ cần **bôi đen → chuột phải → chọn ngôn ngữ đích**, extension sẽ tự động dùng **Gemini API Key** cá nhân để chuyển đổi câu chữ sang ngôn ngữ mong muốn (tự nhiên, đúng ngữ cảnh giao tiếp) và **thay thế trực tiếp ngay tại chỗ** (hoặc hiển thị thẻ xem trước nếu vùng chọn không thể chỉnh sửa).
- **Điểm nhấn kỹ thuật:**
  1. **Cơ chế Model Fallback 5 tầng** từ model mạnh nhất xuống model nhẹ/nhanh hơn để đảm bảo luôn có phản hồi ngay cả khi model đầu bị quá tải (`429`, `503`), timeout hoặc không khả dụng.
  2. **Thay thế văn bản tương thích cao** với cả `<input>`, `<textarea>`, và các trình soạn thảo `contenteditable` hiện đại (React/Vue, Gmail, Messenger, Discord, Slack, Notion, X, GitHub...).
  3. **Kiến trúc mở rộng ngôn ngữ & sắc thái giao tiếp**, khởi đầu với **Tiếng Anh** và **Tiếng Nhật**, sẵn sàng mở rộng thêm ngôn ngữ mới và lịch sử luyện viết.

---

## 2. Luồng trải nghiệm người dùng (User Flow)

### 2.1. Luồng chính (Core Flow)

```mermaid
flowchart TD
    A["1. Người dùng gõ tiếng Việt trên web (ô chat, email, form...)"] --> B["2. Bôi đen dòng/đoạn văn bản cần chuyển ngữ"]
    B --> C["3. Bấm chuột phải -> Mở Context Menu của trình duyệt"]
    C --> D["4. Chọn Extension -> Chọn Tiếng Anh hoặc Tiếng Nhật"]
    D --> E["5. Content Script chụp ngữ cảnh & vị trí vùng bôi đen, hiện trạng thái Loading"]
    E --> F["6. Background Service Worker gọi Gemini API theo chuỗi Fallback 5 model"]
    F --> G{"Thành công?"}
    G -- "Có" --> H{"Vùng chọn có chỉnh sửa được?"}
    H -- "Có (Input/Textarea/ContentEditable)" --> I["7a. Thay thế text trực tiếp tại chỗ + Hiện Toast thông báo model đã dùng & nút Undo"]
    H -- "Không (Văn bản tĩnh / Read-only)" --> J["7b. Hiện Floating Card cạnh vùng chọn với nút Copy / Đọc kết quả"]
    G -- "Lỗi cấu hình (Thiếu/Sai API Key)" --> K["7c. Thông báo rõ + Nút mở Popup nhập API Key"]
    G -- "Tất cả 5 model đều thất bại" --> L["7d. Báo lỗi chi tiết theo từng model đã thử"]
```

### 2.2. Luồng thiết lập lần đầu (Onboarding)

1. Người dùng cài extension (qua `Load unpacked` trong `chrome://extensions` hoặc gói `.crx`/store).
2. Nhấp vào icon extension trên thanh công cụ để mở **Popup**:
   - Dán **Gemini API Key** (lấy từ Google AI Studio).
   - Bấm **"Kiểm tra kết nối"** để xác thực API Key hợp lệ.
   - Chọn **chế độ hoạt động**:
     - *Thay thế trực tiếp (Mặc định)*: Thay ngay text đã bôi đen và hiện Toast nhỏ góc dưới (có nút **Hoàn tác / Undo**).
     - *Xem trước trước khi thay (Preview Mode)*: Hiện popup nổi nhỏ cạnh vùng chọn để xem câu mới, bấm **Áp dụng** hoặc **Copy**.
   - Chọn **sắc thái giao tiếp mặc định**: Tự nhiên (khuyên dùng) / Lịch sự / Thân mật / Công việc.

### 2.3. Các điểm chạm thao tác nhanh (UX Enhancements)

- **Menu chuột phải (Context Menu - Chính):**
  - `✨ Chuyển ngữ Giao tiếp (Gemini)`
    - `🇬🇧 Sang Tiếng Anh (English)`
    - `🇯🇵 Sang Tiếng Nhật (日本語)`
    - *(Ngăn cách)*
    - `⚙️ Cài đặt API Key & Model`
- **Phím tắt (Optional nhưng cực tiện khi luyện gõ liên tục):**
  - Ví dụ: `Alt + Shift + E` (chuyển sang Tiếng Anh), `Alt + Shift + J` (chuyển sang Tiếng Nhật) — người dùng có thể đổi trong `chrome://extensions/shortcuts`.

---

## 3. Thiết kế cơ chế Fallback Model Gemini

### 3.1. Thứ tự ưu tiên chuỗi Model (Mặc định — Ưu tiên tốc độ phản hồi nhanh nhất)

Extension thử lần lượt từ model nhanh nhất/nhẹ nhất trước để thao tác giao tiếp diễn ra tức thì; chỉ chuyển sang model kế tiếp khi model hiện tại bị quá tải, lỗi máy chủ, timeout hoặc không trả lời được:

| Thứ tự | Model ID | Vai trò trong chuỗi | Ghi chú xử lý |
| :---: | :--- | :--- | :--- |
| **1 (Nhanh nhất)** | `gemini-3.5-flash-lite` | Ưu tiên 1 — siêu nhẹ, độ trễ thấp nhất | Thử đầu tiên để thay thế câu nhanh tức thì |
| **2** | `gemini-3-flash-preview` | Dự phòng nhanh 1 — Flash cân bằng tốc độ | Kích hoạt nếu model 1 lỗi/quá tải |
| **3** | `gemini-3.6-flash` | Dự phòng nhanh 2 — ổn định, tự nhiên | Kích hoạt nếu model 2 lỗi/quá tải |
| **4** | `gemini-3.8-flash` | Dự phòng cao cấp 3 — chất lượng giao tiếp rất tốt | Kích hoạt nếu model 3 lỗi/quá tải |
| **5 (Cuối cùng)** | `gemini-4-hydrogen` | Dự phòng cuối — mạnh nhất / chuyên sâu nhất | Chốt chặn cuối cùng khi các model nhanh quá tải |

### 3.2. Ma trận phân loại lỗi: Khi nào Fallback vs Khi nào Dừng ngay?

Việc phân biệt đúng loại lỗi giúp không lãng phí thời gian gọi nối tiếp 5 model khi lỗi nằm ở cấu hình của người dùng:

| Tình huống lỗi | Mã HTTP / Dấu hiệu | Hành động | Lý do |
| :--- | :--- | :--- | :--- |
| **Quá tải / Giới hạn tốc độ** | `429` (`RESOURCE_EXHAUSTED`) | **Fallback ngay** sang model kế tiếp | Quota RPM/TPM hoặc tải của model hiện tại đang đầy |
| **Lỗi máy chủ / Quá tải hệ thống** | `500`, `502`, `503`, `504` (`UNAVAILABLE`, `INTERNAL`) | **Fallback ngay** | Hạ tầng model đang quá tải hoặc bảo trì tạm thời |
| **Timeout** | Quá `12–15 giây` mỗi model (`AbortController`) | **Huỷ request & Fallback ngay** | Tránh người dùng phải đợi treo ở một model phản hồi chậm |
| **Model chưa mở / Không tìm thấy** | `404` (`NOT_FOUND`) hoặc `400` báo model không hỗ trợ | **Fallback ngay** | API Key/tier của user có thể chưa được cấp quyền cho một model cụ thể trong chuỗi |
| **Phản hồi rỗng / Bị chặn an toàn** | `candidates` rỗng, text rỗng, `finishReason` là `SAFETY` / `RECITATION` / `OTHER` | **Fallback ngay** | Model hiện tại không thể trả lời được yêu cầu |
| **Thiếu API Key** | `apiKey` rỗng trong storage | **Dừng ngay** | Yêu cầu người dùng nhập API Key |
| **API Key không hợp lệ** | `400` / `401` / `403` với `API_KEY_INVALID` | **Dừng ngay** | Key sai thì cả 5 model đều sẽ từ chối |
| **Mất mạng hoàn toàn** | `navigator.onLine === false` hoặc `TypeError: Failed to fetch` | **Dừng ngay** (hoặc báo mất kết nối) | Không có Internet để gọi API |

### 3.3. Chi tiết thuật toán Fallback Engine (`gemini-client.js`)

```text
Endpoint: POST https://generativelanguage.googleapis.com/v1beta/models/{MODEL_ID}:generateContent
Header:   Content-Type: application/json
          x-goog-api-key: <USER_API_KEY>   (truyền qua header thay vì query param để an toàn hơn trong log)
```

1. Kiểm tra `apiKey` hợp lệ (không rỗng) và có text đầu vào.
2. Đọc danh sách `modelChain` từ `chrome.storage.local` (mặc định là 5 model theo đúng thứ tự mục 3.1; người dùng có thể bật/tắt hoặc sắp xếp lại trong trang Cài đặt nếu muốn).
3. *(Tùy chọn thông minh – Smart Cooldown)*: Nếu bật chế độ Smart Cooldown, khi một model bị `429`/`503` liên tiếp, có thể tạm đánh dấu "cooldown" 60 giây trong `chrome.storage.session` để các lần bấm ngay sau đó nhảy thẳng sang model đang khỏe (giảm thời gian chờ từ ~3s xuống <1s). Mặc định có thể tắt hoặc bật với thời gian ngắn để luôn ưu tiên `gemini-4-hydrogen`.
4. Duyệt từng `modelId` trong `modelChain`:
   - Tạo `AbortController` với timeout (mặc định `15000ms`).
   - Gửi request `generateContent`.
   - Nếu `200 OK` và trích xuất được chuỗi text hợp lệ (đã trim):
     - Trả về `{ ok: true, text, modelUsed: modelId, attempts: [...], latencyMs }`.
   - Nếu gặp lỗi thuộc nhóm **Dừng ngay** → Trả lỗi ngay kèm hướng dẫn xử lý.
   - Nếu gặp lỗi thuộc nhóm **Fallback** → Ghi log `{ modelId, status, reason, durationMs }` vào mảng `attempts` và chuyển sang model tiếp theo.
5. Nếu hết cả 5 model mà vẫn thất bại → Trả `{ ok: false, errorType: 'ALL_MODELS_FAILED', attempts }` để UI hiển thị nguyên nhân rõ ràng.

---

## 4. Thiết kế Ngôn ngữ & Prompt Engineering

### 4.1. Ngôn ngữ cơ bản giai đoạn 1

1. **Tiếng Anh (`en` — English)**
   - **Định hướng:** Chuyển câu tiếng Việt (kể cả gõ nhanh, văn nói, viết tắt nhẹ hoặc thiếu dấu) thành câu tiếng Anh tự nhiên như người bản xứ giao tiếp hàng ngày / công việc.
   - **Sắc thái hỗ trợ:**
     - *Tự nhiên / Giao tiếp (Natural — Mặc định)*: Dùng cho chat, bình luận, trao đổi hàng ngày.
     - *Lịch sự / Chuyên nghiệp (Polite / Business)*: Dùng cho email, khách hàng, cấp trên.
     - *Thân mật (Casual)*: Dùng cho bạn bè, đồng nghiệp thân.

2. **Tiếng Nhật (`ja` — 日本語)**
   - **Định hướng:** Chuyển đổi sang tiếng Nhật đúng ngữ cảnh giao tiếp, tránh dịch máy từng chữ gây thiếu tự nhiên hoặc thất lễ.
   - **Sắc thái hỗ trợ:**
     - *Lịch sự tiêu chuẩn (`です/ます` — Teineigo — Mặc định)*: An toàn và chuẩn mực nhất cho phần lớn tình huống giao tiếp tại Nhật / môi trường công ty.
     - *Trang trọng / Kính ngữ (`Keigo` — Business)*: Cho sếp, đối tác, khách hàng.
     - *Thân mật (`タメ口` — Casual)*: Cho bạn bè thân thiết.

### 4.2. Kiến trúc mở rộng ngôn ngữ (Data-Driven)

Thay vì hard-code `if (lang === 'en') ... else if (lang === 'ja')`, mọi ngôn ngữ được định nghĩa trong bảng cấu hình chuẩn (`SUPPORTED_LANGUAGES`):

- Mỗi ngôn ngữ gồm: `id`, `label`, `nativeLabel`, `flag`, `defaultTone`, `tones[]`, `promptRules`, `enabled`.
- Khi cần thêm Tiếng Hàn (`ko`), Tiếng Trung (`zh`), Tiếng Pháp (`fr`)... ở giai đoạn sau, chỉ cần thêm 1 object cấu hình và context menu tự động sinh theo danh sách `enabled`.

### 4.3. Nguyên tắc Prompt để thay thế văn bản sạch sẽ

- **System Instruction chặt chẽ:**
  - Yêu cầu model đóng vai chuyên gia giao tiếp bản ngữ của ngôn ngữ đích.
  - **Chỉ trả về đúng đoạn văn bản sau khi chuyển ngữ**, tuyệt đối không thêm lời mở đầu (`"Dưới đây là..."`), không bọc dấu ngoặc kép thừa, không giải thích trừ khi ở chế độ Preview có bật "Ghi chú học nhanh".
  - **Giữ nguyên cấu trúc:** giữ nguyên xuống dòng, emoji, `@mention`, `#hashtag`, URL, đường dẫn code, hoặc các danh từ riêng.
  - Nếu câu tiếng Việt có lỗi chính tả nhẹ / gõ telex nhầm nhẹ / thiếu dấu rõ ngữ cảnh, hiểu đúng ý định và chuyển ngữ tự nhiên.
- **Tham số `generationConfig`:**
  - `temperature`: `0.3` – `0.4` (đủ tự nhiên trong giao tiếp nhưng ổn định, không bịa nội dung).

---

## 5. Kiến trúc Extension (Manifest V3) & Giải pháp kỹ thuật cốt lõi

### 5.1. Sơ đồ thành phần

```mermaid
flowchart LR
    subgraph WebPage ["Trang Web bất kỳ"]
        CS["Content Script (content-script.js)\n- Đọc selection / activeElement\n- Thay thế text an toàn\n- UI Shadow DOM (Loading / Toast / Preview Card)"]
    end

    subgraph ExtensionCore ["Extension Core (MV3)"]
        BG["Background Service Worker (service-worker.js)\n- Đăng ký Context Menus & Shortcuts\n- Điều phối tab & scripting fallback\n- Lưu lịch sử gần đây"]
        GC["Gemini Client (gemini-client.js)\n- Fallback Chain 5 Model\n- Timeout & Error Classifier"]
        PR["Prompt Builder (prompts.js)\n- Cấu hình EN / JA & Tone"]
    end

    subgraph ExtensionUI ["Giao diện cấu hình"]
        PU["Popup (popup.html/js)\n- Nhập nhanh API Key\n- Chọn Mode & Tone\n- Mini Test Box"]
        OP["Options (options.html/js)\n- Chỉnh thứ tự / bật tắt Model\n- Lịch sử luyện viết\n- Cấu hình Timeout & Ngôn ngữ"]
    end

    API[("Google Gemini REST API")]

    CS <-->|"chrome.tabs.sendMessage\n& runtime.sendMessage"| BG
    BG --> PR
    BG --> GC
    GC -->|"HTTPS POST (API Key Header)"| API
    PU <-->|"chrome.storage.local"| BG
    OP <-->|"chrome.storage.local"| BG
```

### 5.2. Xử lý các bài toán khó trên trình duyệt (Edge Cases quan trọng)

1. **Thay thế text trên các Web App dùng React / Vue / Rich Text Editor (Messenger, Slack, Discord, Gmail, Notion, X, GitHub):**
   - *Vấn đề:* Gán trực tiếp `element.value = newText` thường không kích hoạt state của React/Vue, hoặc làm mất khả năng nhấn `Ctrl+Z` hoàn tác.
   - *Giải pháp đa tầng (Layered Replacement):*
     1. **Cách 1 (Ưu tiên cho Editable & Rich Text):** Đảm bảo focus và vùng selection còn nguyên vị trí, sử dụng `document.execCommand('insertText', false, newText)` — cách này kích hoạt được bộ xử lý sự kiện của trình duyệt, tương thích React/ContentEditable và **giữ nguyên Undo stack (`Ctrl+Z`)**.
     2. **Cách 2 (Fallback cho `<input>` / `<textarea>` React Controlled):** Dùng native prototype setter (`Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set`) kết hợp `setRangeText` và dispatch `InputEvent('input', { bubbles: true, inputType: 'insertText', data: newText })` + `change` event.
     3. **Cách 3 (Fallback cho Rich Text đặc thù):** Giả lập sự kiện `ClipboardEvent('paste')` bằng `DataTransfer` nếu editor chặn `execCommand`.
     4. **Cách 4 (An toàn tuyệt đối):** Nếu không thể chèn trực tiếp (hoặc trang web chặn / user bôi đen text tĩnh không phải ô nhập), **không làm mất kết quả** — tự động mở **Floating Card** có nút `Sao chép (Copy)` và nội dung kết quả.

2. **Chống mất vị trí vùng chọn khi bấm chuột phải:**
   - Lưu lại snapshot vùng chọn (`activeElement`, `selectionStart`/`selectionEnd` hoặc `Range` clone) ngay tại thời điểm `contextmenu` event xảy ra trong `content-script.js` (kèm timestamp ngắn), đề phòng một số trang web làm mất focus/selection khi menu chuột phải mở ra hoặc khi chờ API 1–3 giây.

3. **Cô lập giao diện bằng Shadow DOM:**
   - Mọi UI chèn vào trang web (indicator `Đang chuyển ngữ...`, Toast thông báo kết quả + nút `Undo`, Floating Preview Card) sẽ được gắn trong một **Closed/Open Shadow DOM container** (`#lvgt-shadow-root`) để CSS của Facebook, Gmail, GitHub không bao giờ làm vỡ giao diện của extension, và ngược lại.

4. **Tab đã mở sẵn trước khi cài hoặc reload extension:**
   - Trong MV3, `content_scripts` chỉ tự chạy trên tab mở/refresh *sau khi* cài extension.
   - Khi người dùng bấm chuột phải trên một tab cũ chưa có `content-script.js`, `service-worker.js` bắt lỗi `Receiving end does not exist`, tự động gọi `chrome.scripting.executeScript` để nạp `content-script.js` tức thì rồi thực thi tiếp, hoặc fallback dùng `info.selectionText` nếu là trang hạn chế đặc biệt.

5. **Trang bị hạn chế bởi trình duyệt (`chrome://`, Chrome Web Store, file PDF viewer):**
   - Trình duyệt cấm inject content script vào `chrome://*` hoặc Chrome Web Store. Khi người dùng thao tác ở vùng không hỗ trợ inject, hiển thị notification/popup rõ ràng hoặc mở mini-result trong popup.

6. **Bảo mật API Key:**
   - Chỉ gọi Gemini API từ **Background Service Worker** (không gọi từ Content Script), tránh trang web đang mở đọc lén network request hoặc API Key.
   - Lưu API Key trong `chrome.storage.local` (chỉ nằm trên máy cục bộ của người dùng, không đồng bộ lên sync cloud ngoài ý muốn).
   - Truyền API Key qua HTTP header `x-goog-api-key` thay vì gắn lên URL.

---

## 6. Cấu trúc thư mục dự án đề xuất

Sử dụng **HTML / CSS / Vanilla JS (ES Modules)** thuần chuẩn Manifest V3 — không cần bundler (Webpack/Vite), chạy trực tiếp qua `Load unpacked` trên Chrome/Edge, nhẹ, dễ bảo trì và dễ kiểm tra mã nguồn.

```text
luyen-viet-giao-tiep/
├── ý tưởng.md                        # Tài liệu kế hoạch này
├── manifest.json                     # Cấu hình Manifest V3 (permissions, background, content_scripts, commands)
├── icons/                            # Bộ icon extension (16, 32, 48, 128 px)
├── src/
│   ├── shared/
│   │   ├── constants.js              # Danh sách 5 model fallback, ngôn ngữ EN/JA, sắc thái, mặc định config
│   │   └── storage.js                # Wrapper đọc/ghi chrome.storage.local & session, lưu lịch sử
│   ├── background/
│   │   ├── service-worker.js         # Tạo Context Menu, xử lý click/shortcut, điều phối tab & history
│   │   ├── gemini-client.js          # Gọi Gemini API + Fallback Engine 5 model + Timeout + Error Classifier
│   │   └── prompts.js                # Prompt builder cho Tiếng Anh, Tiếng Nhật & các sắc thái
│   ├── content/
│   │   └── content-script.js         # Bắt selection/contextmenu, thay thế text đa tầng, Shadow DOM UI (Loading/Toast/Card)
│   ├── popup/
│   │   ├── popup.html                # Giao diện popup khi bấm icon extension
│   │   ├── popup.css                 # Style gọn đẹp, hiện đại (Dark/Light hoặc Clean UI)
│   │   └── popup.js                  # Cấu hình nhanh API Key, test kết nối, chọn mode/tone, mini rewriter
│   └── options/
│       ├── options.html              # Trang cài đặt nâng cao & xem lịch sử luyện viết
│       ├── options.css
│       └── options.js                # Sắp xếp/bật tắt model fallback, timeout, smart cooldown, lịch sử
└── tests/
    ├── gemini-client.test.js         # Unit test cơ chế fallback 5 model (dùng node --test, mock fetch)
    └── prompts.test.js               # Unit test sinh prompt cho EN / JA / Tone
```

### Quyền (`permissions`) tối thiểu trong `manifest.json`

- `contextMenus`: Tạo menu chuột phải khi bôi đen văn bản.
- `storage`: Lưu API Key, cấu hình model, ngôn ngữ, chế độ hiển thị và lịch sử cục bộ.
- `activeTab` & `scripting`: Nạp lại content script tức thì nếu tab đã mở trước khi cài extension.
- `host_permissions`: `["https://generativelanguage.googleapis.com/*"]` — chỉ xin quyền gọi đúng domain chính thức của Gemini API.
- `content_scripts`: `matches: ["<all_urls>"]` để bắt selection và thay thế trực tiếp trên các trang web người dùng gõ tiếng Việt.

---

## 7. Kế hoạch triển khai theo từng giai đoạn (Roadmap)

### Giai đoạn 1: Nền tảng & Lõi Fallback Gemini (Core Engine)
- Khởi tạo `manifest.json` (MV3), bộ icon, `src/shared/constants.js` và `src/shared/storage.js`.
- Xây dựng `src/background/prompts.js` tối ưu cho Tiếng Anh và Tiếng Nhật (kèm 3 sắc thái: Tự nhiên, Lịch sự, Thân mật).
- Xây dựng `src/background/gemini-client.js` với chuỗi fallback chính xác:
  1. `gemini-4-hydrogen`
  2. `gemini-3.8-flash`
  3. `gemini-3.6-flash`
  4. `gemini-3-flash-preview`
  5. `gemini-3.5-flash-lite`
- Viết unit tests (`tests/gemini-client.test.js`, `tests/prompts.test.js`) giả lập đủ các kịch bản lỗi `429`, `503`, `404`, `timeout`, `empty candidate`, `API_KEY_INVALID` và kiểm chứng chuyển model tuần tự chính xác.

### Giai đoạn 2: Background & Context Menu
- Xây dựng `src/background/service-worker.js`:
  - Khởi tạo Context Menu khi `onInstalled` và đảm bảo đồng bộ khi khởi động lại.
  - Bắt sự kiện click menu ("Sang Tiếng Anh", "Sang Tiếng Nhật") và phím tắt (`commands`).
  - Xử lý kịch bản tab chưa nạp content script bằng `chrome.scripting.executeScript`.
  - Lưu lịch sử chuyển ngữ gần đây (tối đa 50 mục) gồm: bản gốc, bản dịch, ngôn ngữ, model đã dùng, thời gian phản hồi.

### Giai đoạn 3: Content Script & Thay thế văn bản trên mọi trang web
- Xây dựng `src/content/content-script.js`:
  - Lưu snapshot vị trí selection khi chuột phải.
  - Cơ chế Loading indicator nhẹ gần con trỏ / góc màn hình (không giật trang).
  - Bộ thay thế văn bản đa tầng cho `<input>`, `<textarea>`, `contenteditable` (React/Rich Text) + hỗ trợ nút **Hoàn tác (Undo)** hoàn lại nguyên văn bản tiếng Việt ban đầu.
  - UI bằng **Shadow DOM**:
    - *Toast thông báo*: `✓ Đã chuyển sang Tiếng Anh • gemini-4-hydrogen (hoặc tên model fallback)` + nút `Hoàn tác`.
    - *Floating Preview Card*: Dùng khi bật Preview Mode hoặc khi văn bản nguồn là read-only (có nút `Thay thế`, `Sao chép`, `Đóng`).

### Giai đoạn 4: Giao diện Popup & Options
- Xây dựng `Popup`:
  - Ô nhập & lưu Gemini API Key (có nút Ẩn/Hiện & Kiểm tra kết nối).
  - Bật/tắt chế độ *Thay thế trực tiếp* vs *Xem trước*.
  - Chọn sắc thái giao tiếp mặc định.
  - Khung **Dịch / Luyện viết nhanh** ngay trong popup + hiển thị trạng thái chuỗi 5 model (đánh dấu model vừa phục vụ thành công ở lần gọi gần nhất).
- Xây dựng `Options Page`:
  - Quản lý thứ tự ưu tiên / bật-tắt từng model trong chuỗi 5 model (có nút khôi phục mặc định).
  - Tinh chỉnh timeout mỗi model, bật/tắt Smart Cooldown.
  - Xem & tìm kiếm **Lịch sử luyện viết giao tiếp** (tiện ôn tập câu tiếng Anh / tiếng Nhật đã dùng), xóa lịch sử.

### Giai đoạn 5: Kiểm thử thực tế (Verification)
- Chạy unit tests bằng Node.js (`node --test`).
- Load unpacked lên Chrome/Edge và kiểm thử thực tế trên nhiều loại trang:
  1. Form HTML cơ bản (`<input>`, `<textarea>`).
  2. Ứng dụng chat/mạng xã hội dùng React/Rich Text (`contenteditable` như Messenger/Discord/Gmail/GitHub comment).
  3. Đoạn văn bản tĩnh (chế độ đọc) để kiểm tra Floating Card + nút Copy.
  4. Kịch bản giả lập lỗi model đầu (`429` / `503` / `timeout`) để xác nhận fallback nhảy mượt sang `gemini-3.8-flash` → `gemini-3.6-flash` → `gemini-3-flash-preview` → `gemini-3.5-flash-lite`.

---

## 8. Điểm cần bạn xác nhận trước khi bắt đầu code

Trước khi mình tiến hành tạo mã nguồn extension theo kế hoạch trên, bạn xem qua và xác nhận giúp 3 điểm nhỏ sau (hoặc trả lời **"OK triển khai theo mặc định"** nếu thấy hợp lý hết rồi):

1. **Cách xử lý sau khi chuyển ngữ:** Bạn thích mặc định **thay thế trực tiếp** dòng tiếng Việt thành Tiếng Anh/Nhật ngay tại chỗ (kèm Toast nhỏ có nút `Hoàn tác` + tên model đã chạy), hay muốn mặc định hiện **khung xem trước (Preview Card)** để duyệt rồi mới bấm nút chèn vào? *(Kế hoạch hiện tại hỗ trợ cả 2 và cho đổi trong Popup, mặc định là thay thế trực tiếp cho nhanh).*
2. **Sắc thái Tiếng Nhật mặc định:** Bạn muốn mặc định khi chuyển sang Tiếng Nhật dùng thể **Lịch sự (`です/ます`)** (phù hợp giao tiếp phổ thông & công việc) đúng không?
3. **Thông tin bổ sung khi luyện viết:** Khi chuyển ngữ xong, bạn chỉ cần **đúng câu văn bản kết quả sạch** để gửi/giao tiếp nhanh, hay muốn có tùy chọn bật thêm **1 dòng giải thích/mẹo giao tiếp ngắn** trong chế độ Preview để học?
