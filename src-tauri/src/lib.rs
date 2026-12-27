//! Нативный бэкенд приложения «Коллаген».
//!
//! Отвечает за две вещи:
//! * `save_binary_file` — атомарно сохраняет бинарные данные (PNG/JPEG/PDF), полученные из webview в base64.
//! * `video_*` — принимает JPEG-кадры от Canvas, складывает их во временную папку и кодирует ролик
//!   системным `ffmpeg` (MP4/H.264, WebM/VP9, GIF с собственной палитрой).

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use tauri::State;

/// Общее состояние экспорта видео: активные задания.
#[derive(Default)]
struct ExportState {
    jobs: Mutex<HashMap<String, VideoJob>>,
}

#[derive(Clone)]
struct VideoJob {
    /// Временная папка с JPEG-кадрами `frame_000000.jpg`, `frame_000001.jpg`, ...
    dir: PathBuf,
    /// Сколько кадров уже принято.
    count: u32,
    #[allow(dead_code)]
    width: u32,
    #[allow(dead_code)]
    height: u32,
}

/// Корень временных папок экспорта: `<tmp>/kollagen-export/<job_id>`.
fn export_root() -> PathBuf {
    std::env::temp_dir().join("kollagen-export")
}

fn sanitize_job_id(job_id: &str) -> Result<&str, String> {
    if job_id.is_empty()
        || job_id.len() > 128
        || !job_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err("Некорректный идентификатор задания экспорта".to_string());
    }
    Ok(job_id)
}

fn remove_dir_if_exists(dir: &Path) {
    if dir.exists() {
        let _ = fs::remove_dir_all(dir);
    }
}

/// Декодирует base64 (на всякий случай принимает и `data:image/jpeg;base64,...`).
fn decode_base64(data: &str) -> Result<Vec<u8>, String> {
    let payload = match data.find("base64,") {
        Some(idx) => &data[idx + "base64,".len()..],
        None => data,
    };
    let cleaned: String = payload.chars().filter(|c| !c.is_whitespace()).collect();
    if cleaned.is_empty() {
        return Err("Пустые данные изображения".to_string());
    }
    BASE64
        .decode(cleaned.as_bytes())
        .map_err(|e| format!("Некорректные base64-данные: {e}"))
}

/// Сохраняет файл (PNG, JPEG, PDF), переданный из webview в base64.
///
/// Имя аргументов на стороне JS: `{ path, base64Data }`.
#[tauri::command]
fn save_binary_file(path: String, base64_data: String) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("Не указан путь для сохранения файла".to_string());
    }
    let bytes = decode_base64(&base64_data)?;
    let target = PathBuf::from(&path);
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| {
                format!(
                    "Не удалось создать папку «{}»: {e}",
                    parent.to_string_lossy()
                )
            })?;
        }
    }
    fs::write(&target, &bytes).map_err(|e| {
        format!(
            "Не удалось сохранить файл «{}»: {e}",
            target.to_string_lossy()
        )
    })?;
    Ok(())
}

/// Проверяет, что `ffmpeg` доступен в PATH.
fn ensure_ffmpeg() -> Result<(), String> {
    match Command::new("ffmpeg")
        .arg("-version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
    {
        Ok(status) if status.success() => Ok(()),
        Ok(status) => Err(format!(
            "FFmpeg недоступен (код завершения {:?}). Установите ffmpeg и добавьте его в PATH.",
            status.code()
        )),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err(
            "FFmpeg не найден. Установите ffmpeg и добавьте его в PATH, чтобы экспортировать видео."
                .to_string(),
        ),
        Err(e) => Err(format!("Не удалось запустить ffmpeg: {e}")),
    }
}

/// Начинает задание видеоэкспорта: создаёт чистую временную папку для кадров.
#[tauri::command]
fn video_begin(
    job_id: String,
    width: u32,
    height: u32,
    state: State<'_, ExportState>,
) -> Result<(), String> {
    let id = sanitize_job_id(&job_id)?.to_owned();
    if width == 0 || height == 0 {
        return Err("Некорректный размер видео".to_string());
    }
    ensure_ffmpeg()?;

    let dir = export_root().join(&id);
    if dir.exists() {
        fs::remove_dir_all(&dir)
            .map_err(|e| format!("Не удалось очистить временную папку: {e}"))?;
    }
    fs::create_dir_all(&dir).map_err(|e| format!("Не удалось создать временную папку: {e}"))?;

    let mut jobs = state
        .jobs
        .lock()
        .map_err(|_| "Состояние экспорта заблокировано".to_string())?;
    jobs.insert(
        job_id,
        VideoJob {
            dir,
            count: 0,
            width,
            height,
        },
    );
    Ok(())
}

/// Принимает очередной JPEG-кадр (base64) и пишет его как `frame_{count:06}.jpg`.
/// Возвращает количество принятых кадров.
#[tauri::command]
fn video_push_frame(
    job_id: String,
    jpeg_base64: String,
    state: State<'_, ExportState>,
) -> Result<u32, String> {
    let bytes = decode_base64(&jpeg_base64)?;
    if bytes.is_empty() {
        return Err("Пустой кадр видео".to_string());
    }

    let mut jobs = state
        .jobs
        .lock()
        .map_err(|_| "Состояние экспорта заблокировано".to_string())?;
    let job = jobs
        .get_mut(&job_id)
        .ok_or_else(|| "Задание экспорта видео не найдено".to_string())?;

    let frame_path = job.dir.join(format!("frame_{:06}.jpg", job.count));
    fs::write(&frame_path, &bytes)
        .map_err(|e| format!("Не удалось записать кадр {}: {e}", job.count))?;
    job.count += 1;
    Ok(job.count)
}

/// Собирает аргументы `ffmpeg` для выбранного формата.
///
/// `input_pattern` — путь с `%06d` (например `/tmp/kollagen-export/job/frame_%06d.jpg`).
fn ffmpeg_args_ex(
    format: &str,
    fps: u32,
    quality: f64,
    input_pattern: &str,
    output_path: &str,
    still_duration: Option<f64>,
) -> Result<Vec<String>, String> {
    if fps == 0 {
        return Err("Некорректная частота кадров".to_string());
    }
    let q = if quality.is_finite() {
        quality.clamp(0.0, 1.0)
    } else {
        0.85
    };
    let fmt = format.trim().to_ascii_lowercase();

    let mut args: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
    ];
    if let Some(dur) = still_duration {
        // Статичный коллаж: одно JPEG-изображение зацикливается на всю длительность.
        let d = if dur.is_finite() && dur > 0.0 {
            dur.min(600.0)
        } else {
            1.0
        };
        args.extend([
            "-loop".into(),
            "1".into(),
            "-framerate".into(),
            fps.to_string(),
            "-t".into(),
            format!("{d:.3}"),
            "-i".into(),
            input_pattern.to_string(),
        ]);
    } else {
        args.extend([
            "-framerate".into(),
            fps.to_string(),
            "-start_number".into(),
            "0".into(),
            "-i".into(),
            input_pattern.to_string(),
        ]);
    }

    match fmt.as_str() {
        "mp4" => {
            // quality 0.85 → CRF 17; диапазон 16..32 (меньше = лучше).
            let crf = ((34.0 - q * 20.0).round() as i32).clamp(16, 32);
            args.extend(
                [
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-crf",
                    &crf.to_string(),
                    "-pix_fmt",
                    "yuv420p",
                    "-movflags",
                    "+faststart",
                    "-an",
                ]
                .iter()
                .map(|s| s.to_string()),
            );
        }
        "webm" => {
            // quality 0.85 → CRF 23; диапазон 18..40 (меньше = лучше).
            let crf = ((40.0 - q * 20.0).round() as i32).clamp(18, 40);
            args.extend(
                [
                    "-c:v",
                    "libvpx-vp9",
                    "-b:v",
                    "0",
                    "-crf",
                    &crf.to_string(),
                    "-row-mt",
                    "1",
                    "-cpu-used",
                    "4",
                    "-pix_fmt",
                    "yuv420p",
                    "-an",
                ]
                .iter()
                .map(|s| s.to_string()),
            );
        }
        "gif" => {
            // Качество управляет числом цветов палитры и дизерингом:
            // низкое — меньше цветов и без «шума» (файл сильно меньше),
            // высокое — до 256 цветов и плавный sierra2_4a.
            let colors = ((48.0 + q * 208.0).round() as i32).clamp(16, 256);
            let dither = if q >= 0.72 {
                "sierra2_4a"
            } else if q >= 0.45 {
                "bayer:bayer_scale=4"
            } else if q >= 0.2 {
                "bayer:bayer_scale=3"
            } else {
                "none"
            };
            let vf = format!(
                "split[s0][s1];[s0]palettegen=max_colors={colors}:stats_mode=diff[p];[s1][p]paletteuse=dither={dither}:diff_mode=rectangle"
            );
            args.extend(["-vf".to_string(), vf, "-loop".to_string(), "0".to_string()]);
        }
        other => {
            return Err(format!("Неподдерживаемый формат видео: {other}"));
        }
    }

    args.push(output_path.to_string());
    Ok(args)
}

/// Аргументы ffmpeg для последовательности кадров `frame_%06d.jpg`.
fn ffmpeg_args(
    format: &str,
    fps: u32,
    quality: f64,
    input_pattern: &str,
    output_path: &str,
) -> Result<Vec<String>, String> {
    ffmpeg_args_ex(format, fps, quality, input_pattern, output_path, None)
}

/// Собственно кодирование: запускает ffmpeg в блокирующем пуле и проверяет результат.
async fn encode_video_ex(
    job: &VideoJob,
    output_path: &str,
    format: &str,
    fps: u32,
    quality: f64,
    still_duration: Option<f64>,
) -> Result<(), String> {
    if job.count == 0 {
        return Err("Не отрисовано ни одного кадра видео".to_string());
    }
    if output_path.trim().is_empty() {
        return Err("Не указан путь сохранения видео".to_string());
    }

    let out = PathBuf::from(output_path);
    if let Some(parent) = out.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| {
                format!(
                    "Не удалось создать папку «{}»: {e}",
                    parent.to_string_lossy()
                )
            })?;
        }
    }
    // Убираем возможный старый файл, чтобы не принять его за результат.
    if out.exists() {
        let _ = fs::remove_file(&out);
    }

    let (pattern, args) = if still_duration.is_some() {
        let still = job.dir.join("frame_000000.jpg");
        let still_str = still.to_string_lossy().to_string();
        let args = ffmpeg_args_ex(format, fps, quality, &still_str, output_path, still_duration)?;
        (still, args)
    } else {
        let pattern = job.dir.join("frame_%06d.jpg");
        let pattern_str = pattern.to_string_lossy().to_string();
        let args = ffmpeg_args_ex(format, fps, quality, &pattern_str, output_path, None)?;
        (pattern, args)
    };
    let _ = pattern;

    let output = tauri::async_runtime::spawn_blocking(move || {
        Command::new("ffmpeg")
            .args(&args)
            .stdin(Stdio::null())
            .output()
    })
    .await
    .map_err(|e| format!("Не удалось дождаться завершения ffmpeg: {e}"))?;

    let output = match output {
        Ok(o) => o,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err("FFmpeg не найден. Установите ffmpeg и добавьте его в PATH, чтобы экспортировать видео.".to_string());
        }
        Err(e) => return Err(format!("Не удалось запустить ffmpeg: {e}")),
    };

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stderr = stderr.trim();
        let detail: String = if stderr.is_empty() {
            format!("код завершения {:?}", output.status.code())
        } else {
            let truncated: String = stderr.chars().take(2000).collect();
            if stderr.chars().count() > 2000 {
                format!("{truncated}…")
            } else {
                truncated
            }
        };
        return Err(format!("Ошибка кодирования видео (ffmpeg): {detail}"));
    }

    match fs::metadata(&out) {
        Ok(meta) if meta.len() > 0 => Ok(()),
        Ok(_) => Err("ffmpeg завершился успешно, но итоговый файл пуст".to_string()),
        Err(_) => Err("ffmpeg завершился успешно, но итоговый файл не был создан".to_string()),
    }
}

async fn encode_video(
    job: &VideoJob,
    output_path: &str,
    format: &str,
    fps: u32,
    quality: f64,
) -> Result<(), String> {
    encode_video_ex(job, output_path, format, fps, quality, None).await
}

/// Завершает задание: кодирует накопленные кадры в итоговый файл и убирает временную папку.
#[tauri::command]
async fn video_finish(
    job_id: String,
    output_path: String,
    format: String,
    fps: u32,
    quality: f64,
    state: State<'_, ExportState>,
) -> Result<(), String> {
    let job = {
        let jobs = state
            .jobs
            .lock()
            .map_err(|_| "Состояние экспорта заблокировано".to_string())?;
        jobs.get(&job_id)
            .cloned()
            .ok_or_else(|| "Задание экспорта видео не найдено".to_string())?
    };

    let result = encode_video(&job, &output_path, &format, fps, quality).await;

    // Временные кадры и запись о задании удаляем в любом случае.
    remove_dir_if_exists(&job.dir);
    if let Ok(mut jobs) = state.jobs.lock() {
        jobs.remove(&job_id);
    }
    result
}

/// Быстрый экспорт статичного коллажа: один кадр `frame_000000.jpg` зацикливается
/// ffmpeg на всю длительность ролика (без рендера и передачи сотен одинаковых кадров).
#[tauri::command]
async fn video_finish_still(
    job_id: String,
    output_path: String,
    format: String,
    fps: u32,
    quality: f64,
    duration: f64,
    state: State<'_, ExportState>,
) -> Result<(), String> {
    let job = {
        let jobs = state
            .jobs
            .lock()
            .map_err(|_| "Состояние экспорта заблокировано".to_string())?;
        jobs.get(&job_id)
            .cloned()
            .ok_or_else(|| "Задание экспорта видео не найдено".to_string())?
    };
    if duration <= 0.0 || !duration.is_finite() {
        return Err("Некорректная длительность видео".to_string());
    }

    let result = encode_video_ex(
        &job,
        &output_path,
        &format,
        fps,
        quality,
        Some(duration),
    )
    .await;

    remove_dir_if_exists(&job.dir);
    if let Ok(mut jobs) = state.jobs.lock() {
        jobs.remove(&job_id);
    }
    result
}

/// Аргументы ffmpeg для Live Photo: MP4 (Android Motion Photo) или MOV с идентификатором (Apple).
fn live_ffmpeg_args(
    format: &str,
    fps: u32,
    quality: f64,
    input_pattern: &str,
    output_path: &str,
    identifier: Option<&str>,
) -> Result<Vec<String>, String> {
    let mut args = ffmpeg_args("mp4", fps, quality, input_pattern, output_path)?;
    if format.eq_ignore_ascii_case("mov") {
        // Use mdta metadata keys so `com.apple.quicktime.content.identifier` is written as a real tag.
        if let Some(pos) = args.iter().position(|a| a == "-movflags") {
            if pos + 1 < args.len() {
                args[pos + 1] = "+faststart+use_metadata_tags".to_string();
            }
        }
        let out = args.pop().ok_or_else(|| "Пустые аргументы ffmpeg".to_string())?;
        if let Some(id) = identifier.filter(|s| !s.trim().is_empty()) {
            args.push("-metadata".to_string());
            args.push(format!("com.apple.quicktime.content.identifier={id}"));
        }
        args.push(out);
    }
    Ok(args)
}

/// Кодирует накопленные кадры во временный MP4/MOV и возвращает байты файла в base64.
/// Используется для сборки Live Photo (Android Motion Photo / пара JPG+MOV) на стороне JS.
#[tauri::command]
async fn video_finish_base64(
    job_id: String,
    format: String,
    fps: u32,
    quality: f64,
    identifier: Option<String>,
    state: State<'_, ExportState>,
) -> Result<String, String> {
    let job = {
        let jobs = state
            .jobs
            .lock()
            .map_err(|_| "Состояние экспорта заблокировано".to_string())?;
        jobs.get(&job_id)
            .cloned()
            .ok_or_else(|| "Задание экспорта видео не найдено".to_string())?
    };
    let fmt = format.trim().to_ascii_lowercase();
    let ext = match fmt.as_str() {
        "mp4" => "mp4",
        "mov" => "mov",
        other => return Err(format!("Неподдерживаемый формат Live Photo: {other}")),
    };
    if job.count == 0 {
        remove_dir_if_exists(&job.dir);
        if let Ok(mut jobs) = state.jobs.lock() {
            jobs.remove(&job_id);
        }
        return Err("Не отрисовано ни одного кадра".to_string());
    }
    let output_path = job.dir.join(format!("live-output.{ext}"));
    let pattern = job.dir.join("frame_%06d.jpg").to_string_lossy().to_string();
    let args = live_ffmpeg_args(
        &fmt,
        fps,
        quality,
        &pattern,
        &output_path.to_string_lossy(),
        identifier.as_deref(),
    );
    let result: Result<String, String> = match args {
        Err(e) => Err(e),
        Ok(args) => {
            let out_path = output_path.clone();
            let output = tauri::async_runtime::spawn_blocking(move || {
                Command::new("ffmpeg")
                    .args(&args)
                    .stdin(Stdio::null())
                    .output()
            })
            .await
            .map_err(|e| format!("Не удалось дождаться завершения ffmpeg: {e}"))
            .and_then(|res| match res {
                Ok(o) => Ok(o),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    Err("FFmpeg не найден. Установите ffmpeg и добавьте его в PATH.".to_string())
                }
                Err(e) => Err(format!("Не удалось запустить ffmpeg: {e}")),
            })
            .and_then(|output| {
                if output.status.success() {
                    Ok(())
                } else {
                    let stderr = String::from_utf8_lossy(&output.stderr);
                    let detail: String = stderr.trim().chars().take(1200).collect();
                    Err(format!(
                        "Ошибка кодирования Live Photo (ffmpeg): {}",
                        if detail.is_empty() {
                            format!("код завершения {:?}", output.status.code())
                        } else {
                            detail
                        }
                    ))
                }
            });
            match output {
                Ok(()) => fs::read(&out_path)
                    .map(|bytes| BASE64.encode(bytes))
                    .map_err(|e| format!("Не удалось прочитать закодированный файл: {e}")),
                Err(e) => Err(e),
            }
        }
    };

    remove_dir_if_exists(&job.dir);
    if let Ok(mut jobs) = state.jobs.lock() {
        jobs.remove(&job_id);
    }
    result
}

/// Отменяет задание: удаляет временные кадры и запись о задании.
#[tauri::command]
fn video_cancel(job_id: String, state: State<'_, ExportState>) -> Result<(), String> {
    let removed = {
        let mut jobs = state
            .jobs
            .lock()
            .map_err(|_| "Состояние экспорта заблокировано".to_string())?;
        jobs.remove(&job_id)
    };
    match removed {
        Some(job) => remove_dir_if_exists(&job.dir),
        None => {
            // Задания может не быть в памяти — всё равно подчистим папку, если id корректен.
            if let Ok(id) = sanitize_job_id(&job_id) {
                remove_dir_if_exists(&export_root().join(id));
            }
        }
    }
    Ok(())
}

/// Перекодирует видео в совместимый H.264 MP4 (без звука) через ffmpeg.
///
/// Нужно для видео, которые WebView не умеет декодировать напрямую (например,
/// HEVC из Android Motion Photo) или у которых не применяется поворот кадра.
/// Заодно ffmpeg применяет display-matrix (autorotate), поэтому портретные
/// ролики приходят в правильной ориентации. Возвращает base64 готового MP4.
#[tauri::command]
async fn transcode_video_base64(input_base64: String) -> Result<String, String> {
    ensure_ffmpeg()?;
    let bytes = decode_base64(&input_base64)?;
    if bytes.is_empty() {
        return Err("Пустой видеофайл для перекодирования".to_string());
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = export_root().join(format!("transcode_{stamp}_{}", std::process::id()));
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Не удалось создать временную папку: {e}"))?;
    let input = dir.join("input.bin");
    let output = dir.join("output.mp4");
    fs::write(&input, &bytes).map_err(|e| format!("Не удалось записать видео: {e}"))?;

    let input_s = input.to_string_lossy().to_string();
    let output_s = output.to_string_lossy().to_string();
    let args = vec![
        "-y".to_string(),
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-i".to_string(),
        input_s,
        "-map".to_string(),
        "0:v:0".to_string(),
        "-an".to_string(),
        "-vf".to_string(),
        "fps=30".to_string(),
        "-c:v".to_string(),
        "libx264".to_string(),
        "-preset".to_string(),
        "veryfast".to_string(),
        "-crf".to_string(),
        "24".to_string(),
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
        "-movflags".to_string(),
        "+faststart".to_string(),
        output_s,
    ];

    let result = tauri::async_runtime::spawn_blocking(move || {
        Command::new("ffmpeg")
            .args(&args)
            .stdin(Stdio::null())
            .output()
    })
    .await;

    let response = match result {
        Ok(Ok(out)) if out.status.success() => fs::read(&output)
            .map(|b| BASE64.encode(b))
            .map_err(|e| format!("Не удалось прочитать перекодированное видео: {e}")),
        Ok(Ok(out)) => {
            let stderr = String::from_utf8_lossy(&out.stderr);
            let detail: String = stderr.trim().chars().take(800).collect();
            Err(format!("Не удалось перекодировать видео (ffmpeg): {detail}"))
        }
        Ok(Err(e)) => Err(format!("Не удалось запустить ffmpeg: {e}")),
        Err(e) => Err(format!("Не удалось дождаться ffmpeg: {e}")),
    };
    remove_dir_if_exists(&dir);
    response
}

/// Информация о платформе для анонимной статистики (без имени хоста и пользователя).
#[derive(serde::Serialize)]
struct SystemInfo {
    platform: String,
    arch: String,
}

#[tauri::command]
fn get_system_info() -> SystemInfo {
    SystemInfo {
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
    }
}

/// Максимальный размер файла, который можно перетащить в окно (защита от переполнения памяти).
const MAX_DROPPED_FILE_BYTES: u64 = 320 * 1024 * 1024;

#[derive(serde::Serialize)]
struct DroppedFileData {
    name: String,
    base64: String,
}

#[derive(serde::Serialize)]
struct DroppedFilesResult {
    files: Vec<DroppedFileData>,
    failed: Vec<String>,
}

/// Читает файлы, перетащенные из проводника в окно (нативные события Tauri).
///
/// Возвращает содержимое в base64 и имя файла; неподдерживаемые/слишком большие
/// файлы попадают в `failed` и показываются пользователю как ошибка импорта.
#[tauri::command]
fn read_dropped_files(paths: Vec<String>) -> Result<DroppedFilesResult, String> {
    let mut files = Vec::new();
    let mut failed = Vec::new();
    for raw in paths {
        let path = PathBuf::from(&raw);
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| raw.clone());
        match fs::metadata(&path) {
            Ok(meta) if meta.is_file() && meta.len() > 0 && meta.len() <= MAX_DROPPED_FILE_BYTES => {
                match fs::read(&path) {
                    Ok(bytes) => files.push(DroppedFileData {
                        name,
                        base64: BASE64.encode(bytes),
                    }),
                    Err(_) => failed.push(name),
                }
            }
            _ => failed.push(name),
        }
    }
    Ok(DroppedFilesResult { files, failed })
}

/// Разрешённые адреса для навигации webview: только само приложение.
///
/// Защищает от перехода на `file://` (например, при случайном drop файла) и на
/// внешние сайты — приложение не должно «уезжать» из своего интерфейса.
fn is_allowed_navigation(url: &tauri::Url) -> bool {
    match url.scheme() {
        "tauri" | "about" => true,
        "http" | "https" => matches!(
            url.host_str(),
            Some("tauri.localhost") | Some("localhost") | Some("127.0.0.1")
        ),
        _ => false,
    }
}

/// WebKitGTK 2.54 (Skia-композитор) умеет перерисовывать только «повреждённые»
/// области кадра, из-за чего прозрачное окно на KDE/GNOME периодически становится
/// полностью прозрачным после наведения мыши. Отключаем эту оптимизацию через
/// WebKitSettings (API есть с WebKitGTK 2.42; символы ищем динамически, чтобы
/// приложение запускалось и на старых версиях).
#[cfg(target_os = "linux")]
mod webkit_damage {
    use std::ffi::{c_char, c_int, c_void, CStr};

    const DAMAGE_COMPOSITING: &str = "UseDamagingInformationForCompositing";

    type AllFeatures = unsafe extern "C" fn() -> *mut c_void;
    type ListLength = unsafe extern "C" fn(*mut c_void) -> usize;
    type ListGet = unsafe extern "C" fn(*mut c_void, usize) -> *mut c_void;
    type ListUnref = unsafe extern "C" fn(*mut c_void);
    type Identifier = unsafe extern "C" fn(*mut c_void) -> *const c_char;
    type SetEnabled = unsafe extern "C" fn(*mut c_void, *mut c_void, c_int);

    unsafe fn symbol<T>(name: &CStr) -> Option<T> {
        let address = libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr());
        if address.is_null() {
            None
        } else {
            Some(std::mem::transmute_copy(&address))
        }
    }

    /// Отключает фичу `identifier` у настроек WebKitGTK. Безопасно вызывать на старых версиях.
    unsafe fn disable(settings: *mut c_void, identifier: &str) {
        let (Some(all), Some(length), Some(get), Some(unref), Some(id), Some(set)) = (
            symbol::<AllFeatures>(c"webkit_settings_get_all_features"),
            symbol::<ListLength>(c"webkit_feature_list_get_length"),
            symbol::<ListGet>(c"webkit_feature_list_get"),
            symbol::<ListUnref>(c"webkit_feature_list_unref"),
            symbol::<Identifier>(c"webkit_feature_get_identifier"),
            symbol::<SetEnabled>(c"webkit_settings_set_feature_enabled"),
        ) else {
            return;
        };
        let list = all();
        if list.is_null() {
            return;
        }
        let found = (0..length(list)).map(|i| get(list, i)).find(|feature| {
            let name = id(*feature);
            !name.is_null() && CStr::from_ptr(name).to_bytes() == identifier.as_bytes()
        });
        if let Some(feature) = found {
            set(settings, feature, 0);
        }
        unref(list);
    }

    /// Настраивает webview: полная перерисовка каждого кадра вместо «только повреждённых» участков.
    pub fn configure<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
        let _ = window.with_webview(|platform| {
            use webkit2gtk::{glib::object::ObjectType, WebViewExt};
            if let Some(settings) = platform.inner().settings() {
                // SAFETY: настройки живы на GTK-потоке, которому принадлежит webview.
                unsafe {
                    disable(settings.as_ptr().cast(), DAMAGE_COMPOSITING);
                }
            }
        });
    }
}

/// Точка входа приложения.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // WebKitGTK + проприетарный NVIDIA на Wayland: без этого возможен
    // `Gdk-Message: Error 71` и пустое/прозрачное окно. Переменная читается GTK/WebKit
    // при инициализации, поэтому выставляем её до старта Tauri.
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("__NV_DISABLE_EXPLICIT_SYNC").is_none() {
            std::env::set_var("__NV_DISABLE_EXPLICIT_SYNC", "1");
        }
        // GTK3 на Wayland берёт app_id окна из имени программы (g_get_prgname), а не из
        // GtkApplication ID. Без этого KDE искал .desktop «collagen» и показывал вместо
        // иконки приложения стандартную заглушку «W». Имя должно совпадать с
        // идентификатором приложения и файлом ru.kollagen.app.desktop.
        webkit2gtk::glib::set_prgname(Some("ru.kollagen.app"));
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(ExportState::default())
        .invoke_handler(tauri::generate_handler![
            save_binary_file,
            video_begin,
            video_push_frame,
            video_finish,
            video_finish_base64,
            video_cancel,
            get_system_info,
            read_dropped_files,
            transcode_video_base64,
            video_finish_still
        ])
        .setup(|app| {
            let mut config = app
                .config()
                .app
                .windows
                .first()
                .cloned()
                .ok_or("в конфигурации нет окна main")?;
            // Прозрачное окно (и скруглённые углы) работает только на нативном Wayland.
            // На X11/XWayland с WebKitGTK 2.54 прозрачность даёт невидимое окно, поэтому
            // там создаём обычное непрозрачное окно без CSS-скругления.
            let backend = std::env::var("GDK_BACKEND").unwrap_or_default();
            let wayland_backend = if backend.trim().is_empty() {
                std::env::var_os("WAYLAND_DISPLAY").is_some()
            } else {
                backend
                    .split(',')
                    .any(|part| part.trim().eq_ignore_ascii_case("wayland"))
            };
            let use_transparent = wayland_backend
                && std::env::var_os("WAYLAND_DISPLAY").is_some()
                && std::env::var_os("KOLLAGEN_OPAQUE_WINDOW").is_none();
            config.transparent = use_transparent;

            let mut builder = tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?
                .on_navigation(|url| {
                    let allowed = is_allowed_navigation(url);
                    if !allowed {
                        eprintln!("[collagen] заблокирован переход на {url}");
                    }
                    allowed
                });
            if use_transparent {
                builder = builder.initialization_script("window.__COLLAGEN_TRANSPARENT__ = true;");
            } else {
                builder = builder.background_color(tauri::window::Color(17, 17, 18, 255));
            }
            let window = builder.build()?;
            #[cfg(target_os = "linux")]
            if use_transparent {
                webkit_damage::configure(&window);
            }
            let _ = window.set_focus();
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("ошибка при запуске приложения «Коллаген»");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_plain_and_data_url_base64() {
        // "abc" → "YWJj"
        assert_eq!(decode_base64("YWJj").unwrap(), b"abc");
        assert_eq!(
            decode_base64("data:image/jpeg;base64,YWJ j").unwrap(),
            b"abc"
        );
        assert!(decode_base64("").is_err());
        assert!(decode_base64("!!!").is_err());
    }

    #[test]
    fn rejects_traversal_job_ids() {
        assert!(sanitize_job_id("job-1_abc").is_ok());
        assert!(sanitize_job_id("../evil").is_err());
        assert!(sanitize_job_id("").is_err());
    }

    #[test]
    fn builds_mp4_args_with_expected_crf() {
        let args = ffmpeg_args("mp4", 30, 0.85, "/tmp/frame_%06d.jpg", "/tmp/out.mp4").unwrap();
        let joined = args.join(" ");
        assert!(joined.contains("-framerate 30"));
        assert!(joined.contains("-c:v libx264"));
        assert!(joined.contains("-crf 17"));
        assert!(joined.contains("-pix_fmt yuv420p"));
        assert!(joined.contains("-movflags +faststart"));
        assert!(joined.ends_with("/tmp/out.mp4"));
    }

    #[test]
    fn builds_webm_and_gif_args() {
        let webm = ffmpeg_args("webm", 24, 0.85, "/tmp/frame_%06d.jpg", "/tmp/out.webm")
            .unwrap()
            .join(" ");
        assert!(webm.contains("-c:v libvpx-vp9"));
        assert!(webm.contains("-crf 23"));
        assert!(webm.contains("-row-mt 1"));

        let gif = ffmpeg_args("gif", 15, 0.5, "/tmp/frame_%06d.jpg", "/tmp/out.gif")
            .unwrap()
            .join(" ");
        assert!(gif.contains("palettegen=max_colors=152"));
        assert!(gif.contains("paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle"));
        assert!(gif.contains("-loop 0"));
        let gifLow = ffmpeg_args("gif", 15, 0.1, "/tmp/frame_%06d.jpg", "/tmp/out.gif")
            .unwrap()
            .join(" ");
        assert!(gifLow.contains("palettegen=max_colors=69"));
        assert!(gifLow.contains("paletteuse=dither=none"));
        let gifHigh = ffmpeg_args("gif", 15, 0.9, "/tmp/frame_%06d.jpg", "/tmp/out.gif")
            .unwrap()
            .join(" ");
        assert!(gifHigh.contains("palettegen=max_colors=235"));
        assert!(gifHigh.contains("paletteuse=dither=sierra2_4a"));

        // Статичный коллаж: один файл зацикливается на длительность ролика.
        let still = ffmpeg_args_ex(
            "mp4",
            30,
            0.85,
            "/tmp/frame_000000.jpg",
            "/tmp/out.mp4",
            Some(6.0),
        )
        .unwrap()
        .join(" ");
        assert!(still.contains("-loop 1"));
        assert!(still.contains("-framerate 30 -t 6.000 -i /tmp/frame_000000.jpg"));
        assert!(still.contains("-preset veryfast"));
        assert!(!still.contains("frame_%06d"));

        assert!(ffmpeg_args("avi", 30, 0.5, "a", "b").is_err());
    }

    #[test]
    fn builds_live_mov_args_with_identifier() {
        let args = live_ffmpeg_args(
            "mov",
            30,
            0.85,
            "/tmp/frame_%06d.jpg",
            "/tmp/live.mov",
            Some("ABC123"),
        )
        .unwrap();
        let joined = args.join(" ");
        assert!(joined.contains("-c:v libx264"));
        assert!(joined.contains("+faststart+use_metadata_tags"));
        assert!(joined.contains("-metadata com.apple.quicktime.content.identifier=ABC123"));
        assert_eq!(args.last().map(String::as_str), Some("/tmp/live.mov"));
    }

    #[test]
    fn builds_live_mp4_args_without_identifier() {
        let args = live_ffmpeg_args("mp4", 24, 0.8, "in_%06d.jpg", "out.mp4", None).unwrap();
        let joined = args.join(" ");
        assert!(!joined.contains("content.identifier"));
        assert!(joined.contains("-movflags +faststart"));
        assert_eq!(args.last().map(String::as_str), Some("out.mp4"));
    }

    #[test]
    fn system_info_is_not_empty() {
        let info = get_system_info();
        assert!(!info.platform.is_empty());
        assert!(!info.arch.is_empty());
    }

    #[test]
    fn reads_dropped_files_and_reports_missing() {
        let unique = format!("collagen-drop-test-{}.txt", std::process::id());
        let file_path = std::env::temp_dir().join(&unique);
        fs::write(&file_path, b"drop-me").unwrap();

        let result = read_dropped_files(vec![
            file_path.to_string_lossy().into_owned(),
            "/definitely/missing/collagen-file.png".to_string(),
        ])
        .unwrap();
        let _ = fs::remove_file(&file_path);

        assert_eq!(result.files.len(), 1);
        assert_eq!(result.files[0].name, unique);
        assert_eq!(decode_base64(&result.files[0].base64).unwrap(), b"drop-me");
        assert_eq!(result.failed, vec!["collagen-file.png".to_string()]);
    }
}
