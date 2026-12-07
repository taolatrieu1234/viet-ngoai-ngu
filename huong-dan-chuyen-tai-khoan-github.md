# Hướng Dẫn Quản Lý & Chuyển Đổi 2 Tài Khoản GitHub Trên Windows

Tài liệu ghi chú cách cấu hình và chuyển đổi mượt mà giữa 2 tài khoản GitHub trên cùng một máy Windows (đã cài Git + Windows Git Credential Manager), tránh lỗi `403` hoặc commit nhầm tên/email tác giả.

- **Tài khoản 1 (Global hiện tại):** `nguyen-trong-vy` (`23T1020625@husc.edu.vn`)
- **Tài khoản 2:** `taolatrieu1234` (`zuunguyen23@gmail.com`)

---

## 1. Hiểu đúng 2 lớp cấu hình khi dùng nhiều tài khoản GitHub

Mỗi lần bạn `git commit` và `git push`, Git kiểm tra **2 thông tin hoàn toàn độc lập**:

1. **Danh tính tác giả commit (`user.name` và `user.email`):**
   - Ghi vào lịch sử commit và quyết định GitHub hiển thị avatar của ai.
   - Nếu không chỉnh riêng trong dự án (`--local`), Git sẽ lấy cấu hình chung (`--global` ở `C:\Users\zzz\.gitconfig`).
2. **Thông tin xác thực khi push (`Credential Manager` hoặc `SSH Key`):**
   - Quyết định GitHub có cho phép ghi dữ liệu vào repository hay trả về lỗi `403`.
   - Nếu remote chỉ là `https://github.com/...` và chưa bật `credential.useHttpPath`, Windows **Git Credential Manager** thường lấy lại token đã lưu chung cho domain `github.com` của tài khoản trước đó.

> **Nguyên tắc vàng:** Không đổi `--global` qua lại mỗi lần chuyển dự án. Hãy cấu hình `--local` cho từng thư mục dự án, hoặc dùng SSH Alias / `includeIf` theo thư mục.

---

## 2. Cách 1: Dùng HTTPS tách riêng theo từng repo (Nhanh, dễ làm ngay)

Phù hợp khi bạn đang dùng HTTPS sẵn và muốn push từng repo bằng đúng tài khoản mong muốn.

### 2.1. Thiết lập cho một repo của tài khoản `taolatrieu1234`

Mở PowerShell tại thư mục dự án và chạy:

```powershell
git config --local user.name "taolatrieu1234"
git config --local user.email "zuunguyen23@gmail.com"
git config --local credential.useHttpPath true
```

Gắn **username** trực tiếp vào URL `origin` (thay `<ten-repo>` bằng tên repo thật):

```powershell
# Nếu mới thêm remote lần đầu:
git remote add origin https://taolatrieu1234@github.com/taolatrieu1234/<ten-repo>.git

# Nếu đã có origin sẵn và cần đổi lại URL:
git remote set-url origin https://taolatrieu1234@github.com/taolatrieu1234/<ten-repo>.git
```

### 2.2. Thiết lập cho một repo của tài khoản `nguyen-trong-vy`

```powershell
git config --local user.name "nguyen-trong-vy"
git config --local user.email "23T1020625@husc.edu.vn"
git config --local credential.useHttpPath true
git remote set-url origin https://nguyen-trong-vy@github.com/nguyen-trong-vy/<ten-repo>.git
```

### 2.3. Lưu ý khi cửa sổ đăng nhập GitHub bật lên

- **Đăng nhập bằng trình duyệt:** Trước khi bấm Authorize, hãy kiểm tra xem trình duyệt mặc định đang đăng nhập tài khoản GitHub nào. Nếu trình duyệt đang đăng nhập acc kia thì hãy **Sign out / Switch account** sang đúng acc cần push rồi mới Authorize.
- **Đăng nhập bằng Personal Access Token (PAT):** Chọn tab **Token** và dán token của đúng tài khoản đó:
  - Classic PAT: tick quyền `repo`.
  - Fine-grained PAT: chọn đúng repo và cấp **Read and write** cho mục **Contents**.

### 2.4. Khi bị dính cache `403` do lỡ lưu nhầm tài khoản

Mở **Windows Credential Manager** (tìm `Credential Manager` trong Start Menu) → chọn **Windows Credentials** → tìm và bấm **Remove** ở các dòng liên quan tới:
- `git:https://github.com`
- hoặc `git:https://taolatrieu1234@github.com/...`
- hoặc `git:https://nguyen-trong-vy@github.com/...`

Sau đó chạy lại `git push -u origin main` để đăng nhập lại từ đầu.

---

## 3. Cách 2: Dùng SSH Key riêng cho mỗi tài khoản (Khuyên dùng lâu dài)

Ưu điểm lớn nhất của SSH: **không bao giờ bị Credential Manager lưu nhầm token**, không phụ thuộc tài khoản đang đăng nhập trên trình duyệt.

### Bước 1: Tạo 2 cặp SSH Key riêng biệt

```powershell
# Key cho tài khoản nguyen-trong-vy
ssh-keygen -t ed25519 -C "23T1020625@husc.edu.vn" -f "$env:USERPROFILE\.ssh\id_ed25519_vy"

# Key cho tài khoản taolatrieu1234
ssh-keygen -t ed25519 -C "zuunguyen23@gmail.com" -f "$env:USERPROFILE\.ssh\id_ed25519_trieu"
```

### Bước 2: Thêm Public Key lên từng tài khoản GitHub

In từng public key để copy:

```powershell
Get-Content "$env:USERPROFILE\.ssh\id_ed25519_vy.pub"
Get-Content "$env:USERPROFILE\.ssh\id_ed25519_trieu.pub"
```

Đăng nhập từng tài khoản GitHub → **Settings → SSH and GPG keys → New SSH key** → dán đúng key `.pub` tương ứng.

### Bước 3: Tạo file cấu hình alias trong `C:\Users\zzz\.ssh\config`

```sshconfig
# Tài khoản 1: nguyen-trong-vy
Host github-vy
  HostName github.com
  User git
  IdentityFile ~/.ssh/id_ed25519_vy
  IdentitiesOnly yes

# Tài khoản 2: taolatrieu1234
Host github-trieu
  HostName github.com
  User git
  IdentityFile ~/.ssh/id_ed25519_trieu
  IdentitiesOnly yes
```

Kiểm tra kết nối từng tài khoản:

```powershell
ssh -T git@github-vy
ssh -T git@github-trieu
```

Nếu thấy `Hi nguyen-trong-vy!` và `Hi taolatrieu1234!` là thành công.

### Bước 4: Cách dùng với mỗi repo

- **Clone repo mới của acc `taolatrieu1234`:**
  ```powershell
  git clone git@github-trieu:taolatrieu1234/<ten-repo>.git
  ```
- **Hoặc đổi remote của repo có sẵn sang SSH của `taolatrieu1234`:**
  ```powershell
  git remote set-url origin git@github-trieu:taolatrieu1234/<ten-repo>.git
  ```
- Đừng quên vẫn set đúng `--local user.name` và `user.email` cho repo đó (hoặc dùng Cách 4 bên dưới để tự động hóa hoàn toàn).

---

## 4. Cách 3 (Tự động hóa): Phân chia thư mục gốc với `includeIf`

Nếu bạn có nhiều dự án cho cả 2 acc, chỉ cần chia thành 2 thư mục gốc trên ổ đĩa:
- `C:\Users\zzz\Desktop\github-vy\...` (cho acc `nguyen-trong-vy`)
- `C:\Users\zzz\Desktop\github-trieu\...` (cho acc `taolatrieu1234`)

Trong file `C:\Users\zzz\.gitconfig`, thêm 2 đoạn sau vào cuối file:

```ini
[includeIf "gitdir:C:/Users/zzz/Desktop/github-vy/"]
    path = C:/Users/zzz/.gitconfig-vy

[includeIf "gitdir:C:/Users/zzz/Desktop/github-trieu/"]
    path = C:/Users/zzz/.gitconfig-trieu
```

Tạo `C:\Users\zzz\.gitconfig-vy`:
```ini
[user]
    name = nguyen-trong-vy
    email = 23T1020625@husc.edu.vn
[credential]
    useHttpPath = true
```

Tạo `C:\Users\zzz\.gitconfig-trieu`:
```ini
[user]
    name = taolatrieu1234
    email = zuunguyen23@gmail.com
[credential]
    useHttpPath = true
```

Từ đó về sau, mọi repo nằm trong `github-trieu\` tự động nhận danh tính `taolatrieu1234`, không cần gõ `git config --local` thủ công nữa.

---

## 5. Checklist "Khám bệnh nhanh" trước khi `git push`

Chạy cụm lệnh này trong thư mục repo để kiểm tra chắc chắn mọi thứ đúng acc mình muốn:

```powershell
git status
git remote -v
git config --show-origin user.name
git config --show-origin user.email
git log -n 1 --format="Last commit: %h | %an <%ae> | %s"
```

### Bảng xử lý nhanh các lỗi hay gặp

| Thông báo lỗi | Nguyên nhân | Cách sửa nhanh |
| :--- | :--- | :--- |
| `error: src refspec main does not match any` | Chưa có commit nào trên nhánh `main` (hoặc nhánh đang tên `master`) | Chạy `git add .` → `git commit -m "..."`. Nếu nhánh tên `master` thì đổi thành `main` bằng `git branch -M main`. |
| `The requested URL returned error: 403` | Token lưu trong Credential Manager là của tài khoản kia hoặc thiếu quyền | Gắn `username@` vào URL (`https://taolatrieu1234@github.com/...`), bật `credential.useHttpPath true`, xóa cache cũ trong Windows Credential Manager và push lại. |
| Push được nhưng commit hiện sai tên/avatar trên GitHub | `user.email` chưa khớp với email trên tài khoản GitHub đó | Sửa `--local user.name` & `user.email`. Nếu **chưa push**, chạy `git commit --amend --reset-author --no-edit` rồi push. |
| `Repository not found` | Tên repo gõ sai hoặc repo là Private của acc khác mà bạn đang xác thực bằng acc không có quyền | Kiểm tra lại URL `origin` bằng `git remote -v` và kiểm tra lại token/SSH key đang dùng. |

---

> **Lưu ý bảo mật:** Nếu bạn định push repo `viet-ngoai-ngu` ở chế độ **Public** và không muốn lộ tên/email của tài khoản GitHub còn lại trên repo công khai, hãy giữ file ghi chú này ở máy cục bộ (hoặc thêm tên file này vào `.gitignore` trước khi chạy `git add .`).
