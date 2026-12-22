use aes_gcm::aead::Aead;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use base64::Engine;
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::{Emitter, LogicalSize, Manager};

static PROVISION_AGENT_PID: OnceLock<Mutex<Option<u32>>> = OnceLock::new();

fn provision_agent_pid() -> &'static Mutex<Option<u32>> {
    PROVISION_AGENT_PID.get_or_init(|| Mutex::new(None))
}

static RECOVER_LINK: OnceLock<Mutex<Option<String>>> = OnceLock::new();

fn recover_link_slot() -> &'static Mutex<Option<String>> {
    RECOVER_LINK.get_or_init(|| Mutex::new(None))
}

// El enlace `prisma://recover?...` del correo llega como argumento del proceso
// cuando Windows abre el launcher por el esquema registrado.
fn capture_recover_link_from_args() {
    for arg in std::env::args().skip(1) {
        if arg.starts_with("prisma://") {
            if let Ok(mut slot) = recover_link_slot().lock() {
                *slot = Some(arg);
            }
            return;
        }
    }
}

#[tauri::command]
fn take_recover_link(window: tauri::WebviewWindow) -> Option<String> {
    // Sólo la ventana principal consume el enlace: la de setup se monta
    // primero y se lo llevaría sin mostrarlo nunca.
    if window.label() != "main" {
        return None;
    }
    recover_link_slot().lock().ok().and_then(|mut slot| slot.take())
}

#[derive(Serialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub extension: String,
    pub size: u64,
}

#[derive(Serialize)]
pub struct DriveEntry {
    pub name: String,
    pub path: String,
}

#[derive(Serialize)]
pub struct SpecialFolder {
    pub label: String,
    pub path: String,
    pub icon: String,
}

#[derive(Serialize)]
pub struct LauncherState {
    pub data_dir: String,
    pub assets_dir: String,
    pub needs_setup: bool,
    pub user_name: Option<String>,
    pub terms_version: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct UserData {
    name: String,
    #[serde(default)]
    terms_version: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct UserDataFile {
    version: u32,
    nonce: String,
    data: String,
}

fn prisma_dir() -> Result<PathBuf, String> {
    let base = std::env::var("APPDATA")
        .or_else(|_| std::env::var("LOCALAPPDATA"))
        .unwrap_or_else(|_| {
            std::env::var("USERPROFILE").unwrap_or_else(|_| String::from("C:\\Users\\User"))
        });

    let root = PathBuf::from(base).join(".prisma");
    std::fs::create_dir_all(root.join("assets"))
        .map_err(|error| format!("No se pudo crear .prisma: {}", error))?;

    Ok(root)
}

fn user_data_path() -> Result<PathBuf, String> {
    Ok(prisma_dir()?.join("userData.json"))
}

fn encryption_key() -> [u8; 32] {
    let username = std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_default();
    let computer = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_default();

    let material = format!("prisma-launcher::{}::{}::v1", username, computer);
    let digest = Sha256::digest(material.as_bytes());
    let mut key = [0u8; 32];
    key.copy_from_slice(&digest);
    key
}

fn is_valid_name(name: &str) -> bool {
    let trimmed = name.trim();
    trimmed.chars().count() > 2 && trimmed.chars().any(|value| value.is_alphabetic())
}

fn read_user_data() -> Option<UserData> {
    let bytes = std::fs::read(user_data_path().ok()?).ok()?;
    let file: UserDataFile = serde_json::from_slice(&bytes).ok()?;

    if file.version != 1 {
        return None;
    }

    let nonce_bytes = base64::engine::general_purpose::STANDARD.decode(file.nonce).ok()?;
    if nonce_bytes.len() != 12 {
        return None;
    }

    let ciphertext = base64::engine::general_purpose::STANDARD.decode(file.data).ok()?;
    let cipher = Aes256Gcm::new_from_slice(&encryption_key()).ok()?;
    let plaintext = cipher
        .decrypt(Nonce::from_slice(&nonce_bytes), ciphertext.as_slice())
        .ok()?;
    let user_data: UserData = serde_json::from_slice(&plaintext).ok()?;

    if !is_valid_name(&user_data.name) {
        return None;
    }

    Some(user_data)
}

fn read_user_name() -> Option<String> {
    read_user_data().map(|data| data.name.trim().to_string())
}

fn write_user_data(name: &str, terms_version: Option<String>) -> Result<(), String> {
    let plaintext = serde_json::to_vec(&UserData {
        name: name.trim().to_string(),
        terms_version,
    })
    .map_err(|error| format!("No se pudo preparar userData: {}", error))?;

    let cipher = Aes256Gcm::new_from_slice(&encryption_key())
        .map_err(|error| format!("No se pudo crear el cifrado: {}", error))?;

    let mut nonce_bytes = [0u8; 12];
    OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);

    let ciphertext = cipher
        .encrypt(nonce, plaintext.as_slice())
        .map_err(|error| format!("No se pudo cifrar userData: {}", error))?;

    let file = UserDataFile {
        version: 1,
        nonce: base64::engine::general_purpose::STANDARD.encode(nonce_bytes),
        data: base64::engine::general_purpose::STANDARD.encode(ciphertext),
    };

    let json = serde_json::to_vec_pretty(&file)
        .map_err(|error| format!("No se pudo serializar userData: {}", error))?;

    std::fs::write(user_data_path()?, json)
        .map_err(|error| format!("No se pudo guardar userData: {}", error))
}

fn build_state() -> Result<LauncherState, String> {
    let root = prisma_dir()?;
    let user_data = read_user_data();

    Ok(LauncherState {
        data_dir: root.to_string_lossy().into_owned(),
        assets_dir: root.join("assets").to_string_lossy().into_owned(),
        needs_setup: user_data.is_none(),
        user_name: user_data
            .as_ref()
            .map(|data| data.name.trim().to_string()),
        terms_version: user_data.and_then(|data| data.terms_version),
    })
}

#[tauri::command]
fn initialize_launcher() -> Result<LauncherState, String> {
    build_state()
}

#[tauri::command]
fn save_user_name(name: &str) -> Result<LauncherState, String> {
    let trimmed = name.trim();
    if !is_valid_name(trimmed) {
        return Err(String::from("El nombre debe tener más de 2 caracteres y al menos una letra."));
    }

    // Re-guardar el nombre no debe invalidar unos términos ya aceptados.
    let terms_version = read_user_data().and_then(|data| data.terms_version);
    write_user_data(trimmed, terms_version)?;
    build_state()
}

#[tauri::command]
fn accept_terms(version: &str) -> Result<LauncherState, String> {
    let trimmed = version.trim();
    if trimmed.is_empty() {
        return Err(String::from("La versión de los términos no puede estar vacía."));
    }

    let name = read_user_name()
        .ok_or_else(|| String::from("No hay un usuario configurado para registrar los términos."))?;

    write_user_data(&name, Some(trimmed.to_string()))?;
    build_state()
}

#[tauri::command]
fn resize_setup_window(app: tauri::AppHandle, width: f64, height: f64) -> Result<(), String> {
    let setup = app
        .get_webview_window("setup")
        .ok_or_else(|| String::from("La ventana de configuración no está abierta."))?;

    let width = width.clamp(480.0, 1200.0);
    let height = height.clamp(300.0, 900.0);

    setup
        .set_size(LogicalSize::new(width, height))
        .map_err(|error| format!("No se pudo redimensionar el setup: {}", error))?;
    setup
        .center()
        .map_err(|error| format!("No se pudo centrar el setup: {}", error))?;

    Ok(())
}

#[tauri::command]
fn get_window_label(window: tauri::WebviewWindow) -> String {
    window.label().to_string()
}

#[tauri::command]
fn start_window_drag(window: tauri::WebviewWindow) {
    let _ = window.start_dragging();
}

#[tauri::command]
fn complete_setup(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(setup) = app.get_webview_window("setup") {
        setup.close().map_err(|error| format!("No se pudo cerrar setup: {}", error))?;
    }

    if let Some(main) = app.get_webview_window("main") {
        main.show().map_err(|error| format!("No se pudo mostrar el launcher: {}", error))?;
        main.set_focus().map_err(|error| format!("No se pudo enfocar el launcher: {}", error))?;
    }

    app.emit("prisma-setup-complete", ())
        .map_err(|error| format!("No se pudo notificar el setup: {}", error))?;

    Ok(())
}

#[tauri::command]
fn exit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn list_directory(path: &str) -> Result<Vec<FileEntry>, String> {
    let entries = std::fs::read_dir(path)
        .map_err(|error| format!("No se pudo leer el directorio: {}", error))?;

    let mut result: Vec<FileEntry> = Vec::new();

    for entry in entries.flatten() {
        let file_type = match entry.file_type() {
            Ok(value) => value,
            Err(_) => continue,
        };

        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }

        let is_dir = file_type.is_dir();
        let size = if is_dir {
            0
        } else {
            entry.metadata().map(|metadata| metadata.len()).unwrap_or(0)
        };
        let extension = if is_dir {
            String::new()
        } else {
            entry.path()
                .extension()
                .map(|value| value.to_string_lossy().to_lowercase())
                .unwrap_or_default()
        };

        result.push(FileEntry {
            name,
            path: entry.path().to_string_lossy().into_owned(),
            is_dir,
            extension,
            size,
        });
    }

    result.sort_by(|a, b| {
        if a.is_dir != b.is_dir {
            return b.is_dir.cmp(&a.is_dir);
        }
        a.name.to_lowercase().cmp(&b.name.to_lowercase())
    });

    Ok(result)
}

#[tauri::command]
fn get_drives() -> Vec<DriveEntry> {
    let mut drives = Vec::new();

    for letter in b'A'..=b'Z' {
        let path = format!("{}:\\", letter as char);
        if std::path::Path::new(&path).exists() {
            drives.push(DriveEntry {
                name: format!("{}:", letter as char),
                path,
            });
        }
    }

    drives
}

#[tauri::command]
fn get_special_folders() -> Vec<SpecialFolder> {
    let home = std::env::var("USERPROFILE").unwrap_or_else(|_| String::from("C:\\Users\\User"));

    let mut folders = vec![
        SpecialFolder { label: String::from("Escritorio"), path: format!("{}\\Desktop", home), icon: String::from("desktop") },
        SpecialFolder { label: String::from("Documentos"), path: format!("{}\\Documents", home), icon: String::from("documents") },
        SpecialFolder { label: String::from("Descargas"), path: format!("{}\\Downloads", home), icon: String::from("downloads") },
        SpecialFolder { label: String::from("Imágenes"), path: format!("{}\\Pictures", home), icon: String::from("pictures") },
        SpecialFolder { label: String::from("Música"), path: format!("{}\\Music", home), icon: String::from("music") },
        SpecialFolder { label: String::from("Videos"), path: format!("{}\\Videos", home), icon: String::from("videos") },
    ];

    folders.retain(|folder| std::path::Path::new(&folder.path).exists());
    folders
}

#[derive(Serialize)]
pub struct WorkshopFolderStatus {
    pub path: String,
    pub exists: bool,
    pub is_dir: bool,
    pub writable: bool,
}

// `canonicalize` devuelve rutas `\\?\C:\...`; el resto del launcher trabaja
// con la forma normal, así que se limpia el prefijo antes de devolverla.
fn normalize_windows_path(path: &std::path::Path) -> String {
    let text = path.to_string_lossy().into_owned();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{}", rest);
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return rest.to_string();
    }
    text
}

#[tauri::command]
fn create_workshop_folder(path: &str) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(String::from("La ruta del Workshop Folder está vacía."));
    }

    // La carpeta física «Prisma Workshop Folder» se crea dentro de la
    // ubicación elegida; nunca se sobrescribe una existente.
    let parent = PathBuf::from(trimmed);
    if parent.exists() && !parent.is_dir() {
        return Err(String::from("La ubicación elegida no es una carpeta."));
    }

    let target = parent.join("Prisma Workshop Folder");
    if target.exists() {
        return Err(String::from(
            "Ya existe «Prisma Workshop Folder» en esa ubicación. Elegí otra carpeta.",
        ));
    }

    fs::create_dir_all(&target)
        .map_err(|error| format!("No se pudo crear el Workshop Folder: {}", error))?;

    // Prueba real de escritura antes de registrar nada.
    let probe = target.join(".prisma-workshop-probe");
    if fs::write(&probe, b"prisma").is_err() {
        let _ = fs::remove_dir(&target);
        return Err(String::from(
            "La ubicación no tiene permiso de escritura.",
        ));
    }
    let _ = fs::remove_file(&probe);

    let resolved = fs::canonicalize(&target).unwrap_or(target);
    if !resolved.is_dir() {
        return Err(String::from("La ruta elegida no es una carpeta."));
    }

    Ok(normalize_windows_path(&resolved))
}

// Borrado físico completo de un Workshop Folder. Guardia dura: sólo se borra
// una carpeta llamada exactamente «Prisma Workshop Folder» — nunca la raíz de
// un disco ni una carpeta elegida por error. Desvincular sin borrar es otra
// operación (sólo quita el registro en el frontend).
#[tauri::command]
fn delete_workshop_folder(path: &str) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(String::from("La ruta del Workshop Folder está vacía."));
    }

    let target = PathBuf::from(trimmed);
    let folder_name = target
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_default();
    if !folder_name.eq_ignore_ascii_case("Prisma Workshop Folder") {
        return Err(String::from(
            "Por seguridad sólo se puede eliminar una carpeta llamada «Prisma Workshop Folder».",
        ));
    }
    if !target.exists() {
        return Err(String::from("Ese Workshop Folder ya no existe en disco."));
    }
    if !target.is_dir() {
        return Err(String::from("La ruta registrada no es una carpeta."));
    }

    fs::remove_dir_all(&target)
        .map_err(|error| format!("No se pudo eliminar el Workshop Folder: {}", error))?;

    Ok(normalize_windows_path(&target))
}

#[tauri::command]
fn workshop_folder_status(path: &str) -> WorkshopFolderStatus {
    let target = PathBuf::from(path.trim());
    let exists = target.exists();
    let is_dir = target.is_dir();
    let mut writable = false;

    if is_dir {
        // Prueba real de escritura: crear y borrar un archivo marcador.
        let probe = target.join(".prisma-workshop-probe");
        if fs::write(&probe, b"prisma").is_ok() {
            writable = true;
            let _ = fs::remove_file(&probe);
        }
    }

    WorkshopFolderStatus {
        path: path.to_string(),
        exists,
        is_dir,
        writable,
    }
}

#[tauri::command]
fn path_exists(path: &str) -> bool {
    std::path::Path::new(path).exists()
}

#[tauri::command]
fn read_file_as_data_url(path: &str) -> Result<String, String> {
    use base64::Engine;

    let bytes = std::fs::read(path)
        .map_err(|error| format!("No se pudo leer el archivo: {}", error))?;

    let extension = std::path::Path::new(path)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_lowercase();

    let mime = match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "mp3" => "audio/mpeg",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "flac" => "audio/flac",
        _ => "application/octet-stream",
    };

    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:{};base64,{}", mime, encoded))
}

// ---------- Secretos del File Server: Tauri Stronghold ----------
// Los secretos viven en un snapshot cifrado (vault.stronghold) gestionado por
// IOTA Stronghold. La contraseña maestra se guarda en el almacén de credenciales
// del sistema (Credential Manager en Windows), nunca en el código ni en el
// frontend. secrets.json se conserva únicamente para migrar credenciales
// antiguas cifradas con AES-256-GCM.

use iota_stronghold::Client;
use keyring::Entry;
use tauri_plugin_stronghold::kdf::KeyDerivation;
use tauri_plugin_stronghold::stronghold::Stronghold as Vault;

const CLIENT_PATH: &[u8] = b"prisma-fileserver";
const KEYRING_SERVICE: &str = "PrismaLauncher";
const KEYRING_USER: &str = "stronghold-master";

fn secrets_path() -> Result<PathBuf, String> {
    Ok(prisma_dir()?.join("secrets.json"))
}

fn stronghold_salt_path() -> Result<PathBuf, String> {
    Ok(prisma_dir()?.join("stronghold.salt"))
}

fn stronghold_snapshot_path() -> Result<PathBuf, String> {
    Ok(prisma_dir()?.join("vault.stronghold"))
}

fn master_password() -> Result<String, String> {
    let entry = Entry::new(KEYRING_SERVICE, KEYRING_USER)
        .map_err(|error| format!("No se pudo acceder al almacén de credenciales: {}", error))?;

    if let Ok(password) = entry.get_password() {
        if !password.is_empty() {
            return Ok(password);
        }
    }

    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    let password = base64::engine::general_purpose::STANDARD.encode(bytes);
    entry
        .set_password(&password)
        .map_err(|error| format!("No se pudo guardar la clave maestra: {}", error))?;
    Ok(password)
}

fn open_vault() -> Result<Vault, String> {
    let password = master_password()?;
    let hash = KeyDerivation::argon2(&password, &stronghold_salt_path()?);
    Vault::new(stronghold_snapshot_path()?, hash)
        .map_err(|error| format!("No se pudo abrir el cofre Stronghold: {}", error))
}

fn vault() -> Result<&'static Vault, String> {
    static VAULT: OnceLock<Result<Vault, String>> = OnceLock::new();
    VAULT
        .get_or_init(open_vault)
        .as_ref()
        .map_err(|error| error.clone())
}

fn vault_client(vault: &Vault) -> Result<Client, String> {
    if let Ok(client) = vault.get_client(CLIENT_PATH) {
        return Ok(client);
    }
    if let Ok(client) = vault.load_client(CLIENT_PATH) {
        return Ok(client);
    }
    vault
        .create_client(CLIENT_PATH)
        .map_err(|error| format!("No se pudo crear el cliente Stronghold: {}", error))
}

fn is_valid_secret_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 64
        && key
            .chars()
            .all(|character| character.is_ascii_lowercase() || character.is_ascii_digit() || matches!(character, '.' | '_' | '-'))
}

#[derive(Serialize, Deserialize)]
struct SecretEntry {
    nonce: String,
    data: String,
}

#[derive(Serialize, Deserialize)]
struct SecretsFile {
    version: u32,
    entries: std::collections::BTreeMap<String, SecretEntry>,
}

fn read_secrets() -> SecretsFile {
    std::fs::read(secrets_path().unwrap_or_default())
        .ok()
        .and_then(|bytes| serde_json::from_slice::<SecretsFile>(&bytes).ok())
        .filter(|file| file.version == 1)
        .unwrap_or_else(|| SecretsFile {
            version: 1,
            entries: std::collections::BTreeMap::new(),
        })
}

fn write_secrets(file: &SecretsFile) -> Result<(), String> {
    let bytes = serde_json::to_vec(file).map_err(|error| format!("No se pudieron serializar los secretos: {}", error))?;
    std::fs::write(secrets_path()?, bytes).map_err(|error| format!("No se pudo guardar el secreto: {}", error))
}

// Solo se usa al migrar un secrets.json legacy al cofre Stronghold.
fn decrypt_value(entry: &SecretEntry) -> Result<String, String> {
    let nonce_bytes = base64::engine::general_purpose::STANDARD
        .decode(&entry.nonce)
        .map_err(|error| format!("Nonce inválido: {}", error))?;
    if nonce_bytes.len() != 12 {
        return Err(String::from("Nonce inválido"));
    }

    let ciphertext = base64::engine::general_purpose::STANDARD
        .decode(&entry.data)
        .map_err(|error| format!("Dato inválido: {}", error))?;
    let cipher = Aes256Gcm::new_from_slice(&encryption_key())
        .map_err(|error| format!("Clave inválida: {}", error))?;

    let plaintext = cipher
        .decrypt(Nonce::from_slice(&nonce_bytes), ciphertext.as_slice())
        .map_err(|error| format!("No se pudo descifrar: {}", error))?;

    String::from_utf8(plaintext).map_err(|error| format!("Secreto ilegible: {}", error))
}

#[tauri::command]
fn save_secret(key: &str, value: &str) -> Result<(), String> {
    if !is_valid_secret_key(key) {
        return Err(String::from("Clave de secreto inválida"));
    }

    let stronghold = vault()?;
    let client = vault_client(stronghold)?;
    client
        .store()
        .insert(key.as_bytes().to_vec(), value.as_bytes().to_vec(), None)
        .map_err(|error| format!("No se pudo guardar el secreto: {}", error))?;
    stronghold
        .save()
        .map_err(|error| format!("No se pudo persistir el cofre: {}", error))
}

#[tauri::command]
fn load_secret(key: &str) -> Result<Option<String>, String> {
    if !is_valid_secret_key(key) {
        return Err(String::from("Clave de secreto inválida"));
    }

    let stronghold = vault()?;
    let client = vault_client(stronghold)?;
    if let Some(bytes) = client
        .store()
        .get(key.as_bytes())
        .map_err(|error| format!("No se pudo leer el secreto: {}", error))?
    {
        let value = String::from_utf8(bytes)
            .map_err(|error| format!("Secreto ilegible en Stronghold: {}", error))?;
        return Ok(Some(value));
    }

    // Migración transparente desde el antiguo secrets.json (AES-256-GCM).
    let mut file = read_secrets();
    if let Some(entry) = file.entries.get(key) {
        if let Ok(value) = decrypt_value(entry) {
            client
                .store()
                .insert(key.as_bytes().to_vec(), value.as_bytes().to_vec(), None)
                .map_err(|error| format!("No se pudo migrar el secreto: {}", error))?;
            let _ = stronghold.save();
            file.entries.remove(key);
            let _ = write_secrets(&file);
            return Ok(Some(value));
        }
    }

    Ok(None)
}

#[tauri::command]
fn delete_secret(key: &str) -> Result<(), String> {
    if !is_valid_secret_key(key) {
        return Err(String::from("Clave de secreto inválida"));
    }

    let stronghold = vault()?;
    let client = vault_client(stronghold)?;
    client
        .store()
        .delete(key.as_bytes())
        .map_err(|error| format!("No se pudo borrar el secreto: {}", error))?;
    stronghold
        .save()
        .map_err(|error| format!("No se pudo persistir el cofre: {}", error))?;

    // También lo sacamos del archivo legacy para que no reaparezca al migrar.
    let mut file = read_secrets();
    if file.entries.remove(key).is_some() {
        let _ = write_secrets(&file);
    }
    Ok(())
}

// Lee un tramo de un archivo en base64 (para subir paquetes grandes por partes
// sin cargar el archivo completo en memoria).
#[tauri::command]
fn read_file_chunk(path: &str, offset: u64, len: u64) -> Result<String, String> {
    use base64::Engine;
    use std::io::{Read, Seek, SeekFrom};

    const MAX_CHUNK: u64 = 8 * 1024 * 1024; // 8 MiB por invocación

    let mut file =
        std::fs::File::open(path).map_err(|error| format!("No se pudo abrir el archivo: {}", error))?;
    file.seek(SeekFrom::Start(offset))
        .map_err(|error| format!("No se pudo posicionar: {}", error))?;

    let size = len.min(MAX_CHUNK) as usize;
    let mut buffer = vec![0u8; size];
    let read = file
        .read(&mut buffer)
        .map_err(|error| format!("No se pudo leer: {}", error))?;
    buffer.truncate(read);

    Ok(base64::engine::general_purpose::STANDARD.encode(buffer))
}

#[tauri::command]
fn get_file_size(path: &str) -> Result<u64, String> {
    let metadata = std::fs::metadata(path)
        .map_err(|error| format!("No se pudo leer el archivo: {}", error))?;
    if !metadata.is_file() {
        return Err(String::from("La ruta no es un archivo"));
    }
    Ok(metadata.len())
}

fn safe_mod_folder_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|character| {
            if matches!(character, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
                || character.is_control()
            {
                '_'
            } else {
                character
            }
        })
        .collect();

    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        String::from("mod")
    } else {
        trimmed.to_string()
    }
}

#[tauri::command]
fn save_background_image(path: &str) -> Result<String, String> {
    let source = std::path::Path::new(path);
    if !source.exists() {
        return Err(String::from("El archivo de imagen no existe"));
    }

    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("png");

    let background_dir = prisma_dir()?.join("backgrounds");
    std::fs::create_dir_all(&background_dir)
        .map_err(|error| format!("No se pudo crear la carpeta de fondos: {}", error))?;

    let destination = background_dir.join(format!("background.{}", extension));
    
    std::fs::copy(source, &destination)
        .map_err(|error| format!("No se pudo copiar la imagen: {}", error))?;

    Ok(destination.to_string_lossy().to_string())
}

#[tauri::command]
fn save_installed_mod(installed_mod: Value) -> Result<Value, String> {
    let name = installed_mod
        .get("name")
        .and_then(|value| value.as_str())
        .ok_or_else(|| String::from("El mod no tiene nombre"))?;

    let folder_name = safe_mod_folder_name(name);
    let folder = prisma_dir()?.join("assets").join(folder_name);
    std::fs::create_dir_all(&folder)
        .map_err(|error| format!("No se pudo crear la carpeta del mod: {}", error))?;

    let folder_path = folder.to_string_lossy().to_string();
    let mut stored = installed_mod;
    if let Some(map) = stored.as_object_mut() {
        map.insert(String::from("folder"), json!(folder_path));
    }

    let manifest = serde_json::to_string_pretty(&stored)
        .map_err(|error| format!("No se pudo serializar el mod: {}", error))?;
    std::fs::write(folder.join("mod.json"), manifest)
        .map_err(|error| format!("No se pudo guardar el mod: {}", error))?;

    Ok(stored)
}

#[tauri::command]
fn get_installed_mods() -> Result<Vec<Value>, String> {
    let assets_dir = prisma_dir()?.join("assets");
    let entries = std::fs::read_dir(&assets_dir)
        .map_err(|error| format!("No se pudo leer la carpeta de assets: {}", error))?;
    let mut mods = Vec::new();

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }

        let manifest_path = path.join("mod.json");
        if !manifest_path.exists() {
            continue;
        }

        let content = match std::fs::read_to_string(&manifest_path) {
            Ok(content) => content,
            Err(_) => continue,
        };

        let mut value: Value = match serde_json::from_str(&content) {
            Ok(value) => value,
            Err(_) => continue,
        };

        reconcile_play_session(&mut value, &manifest_path);

        if let Some(map) = value.as_object_mut() {
            if !map.contains_key("folder") {
                map.insert(
                    String::from("folder"),
                    json!(path.to_string_lossy().to_string()),
                );
            }
        }

        mods.push(value);
    }

    mods.sort_by(|left, right| {
        right
            .get("installedAt")
            .and_then(Value::as_str)
            .cmp(&left.get("installedAt").and_then(Value::as_str))
    });

    Ok(mods)
}

#[tauri::command]
fn launch_executable(path: &str) -> Result<(), String> {
    let executable = PathBuf::from(path);
    if !executable.exists() {
        return Err(String::from("El ejecutable no existe"));
    }

    let working_directory = executable
        .parent()
        .map(|parent| parent.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("C:\\"));

    std::process::Command::new(&executable)
        .current_dir(working_directory)
        .spawn()
        .map_err(|error| format!("No se pudo ejecutar el mod: {}", error))?;

    Ok(())
}

fn manifest_mod_id(value: &Value) -> Option<String> {
    value.get("id").map(|id| {
        id.as_str()
            .map(|text| text.to_string())
            .unwrap_or_else(|| id.to_string())
    })
}

fn write_mod_manifest(path: &std::path::Path, value: &Value) -> Result<(), String> {
    let manifest = serde_json::to_string_pretty(value)
        .map_err(|error| format!("No se pudo serializar el mod: {}", error))?;
    std::fs::write(path, manifest)
        .map_err(|error| format!("No se pudo guardar el mod: {}", error))
}

fn find_mod_manifest(mod_id: &str) -> Result<Option<(PathBuf, Value)>, String> {
    let assets_dir = prisma_dir()?.join("assets");
    if !assets_dir.exists() {
        return Ok(None);
    }

    let entries = std::fs::read_dir(&assets_dir)
        .map_err(|error| format!("No se pudo leer la carpeta de assets: {}", error))?;

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }

        let manifest_path = path.join("mod.json");
        if !manifest_path.exists() {
            continue;
        }

        let content = match std::fs::read_to_string(&manifest_path) {
            Ok(content) => content,
            Err(_) => continue,
        };
        let value: Value = match serde_json::from_str(&content) {
            Ok(value) => value,
            Err(_) => continue,
        };

        if manifest_mod_id(&value).as_deref() == Some(mod_id) {
            return Ok(Some((manifest_path, value)));
        }
    }

    Ok(None)
}

fn add_mod_play_seconds(mod_id: &str, seconds: u64) -> Result<u64, String> {
    let Some((manifest_path, mut value)) = find_mod_manifest(mod_id)? else {
        return Err(String::from("No se encontró el mod instalado"));
    };

    let current = value
        .get("playSeconds")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let total = current.saturating_add(seconds);

    if let Some(map) = value.as_object_mut() {
        map.insert(String::from("playSeconds"), json!(total));
        map.insert(String::from("lastPlayedAt"), json!(now_millis()));
        map.remove("playStartedAt");
        map.remove("playPid");
    }

    write_mod_manifest(&manifest_path, &value)?;
    Ok(total)
}

fn mark_mod_play_session(mod_id: &str, pid: u32, started_at: u64) {
    let Ok(Some((manifest_path, mut value))) = find_mod_manifest(mod_id) else {
        return;
    };

    if let Some(map) = value.as_object_mut() {
        map.insert(String::from("playStartedAt"), json!(started_at));
        map.insert(String::from("playPid"), json!(pid));
    }

    let _ = write_mod_manifest(&manifest_path, &value);
}

// Si el launcher se cerró con un mod en ejecución, la sesión queda marcada en
// el manifiesto. Al volver a leer los mods se acumula el tiempo sólo si el
// proceso ya no está vivo; si sigue corriendo, el hilo que lo espera cerrará
// la sesión cuando termine.
fn reconcile_play_session(value: &mut Value, manifest_path: &std::path::Path) {
    let Some(started_at) = value.get("playStartedAt").and_then(Value::as_u64) else {
        return;
    };
    let pid = value.get("playPid").and_then(Value::as_u64).map(|value| value as u32);

    if pid.map(agent_alive).unwrap_or(false) {
        return;
    }

    let now = now_millis();
    let seconds = now.saturating_sub(started_at) / 1000;
    let current = value
        .get("playSeconds")
        .and_then(Value::as_u64)
        .unwrap_or(0);

    if let Some(map) = value.as_object_mut() {
        map.insert(String::from("playSeconds"), json!(current.saturating_add(seconds)));
        map.insert(String::from("lastPlayedAt"), json!(now));
        map.remove("playStartedAt");
        map.remove("playPid");
    }

    let _ = write_mod_manifest(manifest_path, value);
}

#[tauri::command]
fn launch_mod(app: tauri::AppHandle, path: String, mod_id: Option<String>) -> Result<u32, String> {
    let executable = PathBuf::from(&path);
    if !executable.exists() {
        return Err(String::from("El ejecutable no existe"));
    }

    let working_directory = executable
        .parent()
        .map(|parent| parent.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("C:\\"));

    let started_at = now_millis();
    let mut child = std::process::Command::new(&executable)
        .current_dir(working_directory)
        .spawn()
        .map_err(|error| format!("No se pudo ejecutar el mod: {}", error))?;
    let pid = child.id();

    let tracked_id = mod_id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    if let Some(id) = tracked_id {
        mark_mod_play_session(&id, pid, started_at);

        let event_app = app.clone();
        std::thread::spawn(move || {
            let _ = child.wait();
            let seconds = now_millis().saturating_sub(started_at) / 1000;
            let total = add_mod_play_seconds(&id, seconds).unwrap_or(0);
            let _ = event_app.emit(
                "prisma-mod-exited",
                json!({
                    "modId": id,
                    "seconds": seconds,
                    "playSeconds": total
                }),
            );
        });
    }

    Ok(pid)
}

#[tauri::command]
fn create_mod_shortcut(installed_mod: Value) -> Result<String, String> {
    let name = installed_mod
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("mod");
    let executable = installed_mod
        .get("executablePath")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty());
    let link = installed_mod
        .get("link")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty());

    let shortcuts_dir = prisma_dir()?.join("shortcuts");
    std::fs::create_dir_all(&shortcuts_dir)
        .map_err(|error| format!("No se pudo crear la carpeta de accesos directos: {}", error))?;

    let base_name = safe_mod_folder_name(name);

    if let Some(target) = executable {
        let target_path = PathBuf::from(target);
        if !target_path.exists() {
            return Err(String::from(
                "El ejecutable del mod no existe; no se puede crear el acceso directo",
            ));
        }

        let shortcut = shortcuts_dir.join(format!("{}.lnk", base_name));
        let working_directory = target_path
            .parent()
            .map(|parent| parent.to_string_lossy().to_string())
            .unwrap_or_default();

        let script = format!(
            "$shell = New-Object -ComObject WScript.Shell; \
             $shortcut = $shell.CreateShortcut({}); \
             $shortcut.TargetPath = {}; \
             $shortcut.WorkingDirectory = {}; \
             $shortcut.Save()",
            powershell_quote(&shortcut.to_string_lossy()),
            powershell_quote(&target_path.to_string_lossy()),
            powershell_quote(&working_directory)
        );

        let output = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .output()
            .map_err(|error| format!("No se pudo ejecutar PowerShell: {}", error))?;

        if !output.status.success() || !shortcut.exists() {
            let detail = String::from_utf8_lossy(&output.stderr);
            return Err(format!(
                "No se pudo crear el acceso directo: {}",
                detail.trim()
            ));
        }

        return Ok(shortcut.to_string_lossy().to_string());
    }

    if let Some(url) = link {
        let shortcut = shortcuts_dir.join(format!("{}.url", base_name));
        let content = format!("[InternetShortcut]\r\nURL={}\r\n", url.trim());
        std::fs::write(&shortcut, content)
            .map_err(|error| format!("No se pudo crear el acceso al enlace: {}", error))?;
        return Ok(shortcut.to_string_lossy().to_string());
    }

    Err(String::from("El mod no tiene ejecutable ni enlace para crear un acceso directo"))
}

fn powershell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UninstallResult {
    removed_manifest_path: String,
    removed_install_path: Option<String>,
    install_skipped: bool,
}

// Borra la carpeta instalada en el Workshop sólo si es una instalación
// gestionada por el launcher: su nombre debe ser la carpeta segura del
// mod y la ruta no puede ser una protegida (raíz, perfil, AppData) ni
// estar dentro del almacén interno `.prisma`. Cualquier duda: no borra.
fn remove_managed_install_folder(candidate: &Path, mod_name: &str) -> bool {
    let expected_name = safe_mod_folder_name(mod_name);
    let metadata = match fs::symlink_metadata(candidate) {
        Ok(metadata) => metadata,
        Err(_) => return false,
    };
    if metadata.file_type().is_symlink() {
        let is_expected = candidate
            .file_name()
            .map(|name| name.to_string_lossy().eq_ignore_ascii_case(&expected_name))
            .unwrap_or(false);
        return is_expected && fs::remove_dir(candidate).is_ok();
    }
    let canonical = match fs::canonicalize(candidate) {
        Ok(path) => path,
        Err(_) => return false,
    };
    let is_expected = canonical
        .file_name()
        .map(|name| name.to_string_lossy().eq_ignore_ascii_case(&expected_name))
        .unwrap_or(false);
    if !is_expected || canonical.parent().is_none() {
        return false;
    }
    let protected: Vec<PathBuf> = [
        std::env::var("APPDATA"),
        std::env::var("LOCALAPPDATA"),
        std::env::var("USERPROFILE"),
        std::env::var("ProgramFiles"),
        std::env::var("ProgramFiles(x86)"),
        std::env::var("SystemRoot"),
    ]
    .iter()
    .filter_map(|value| match value {
        Ok(text) if !text.is_empty() => Some(PathBuf::from(text.clone())),
        _ => None,
    })
    .collect();
    for root in &protected {
        if let Ok(root_canonical) = fs::canonicalize(root) {
            if canonical == root_canonical {
                return false;
            }
        }
    }
    if let Ok(prisma_canonical) = prisma_dir().and_then(|dir| fs::canonicalize(&dir).map_err(|e| e.to_string())) {
        if canonical.starts_with(&prisma_canonical) {
            return false;
        }
    }
    fs::remove_dir_all(&canonical).is_ok()
}

#[tauri::command]
fn uninstall_mod(mod_id: String) -> Result<UninstallResult, String> {
    if mod_id.trim().is_empty() {
        return Err(String::from("El mod no tiene identificador"));
    }

    let assets_dir = prisma_dir()?.join("assets");
    let entries = std::fs::read_dir(&assets_dir)
        .map_err(|error| format!("No se pudo leer la carpeta de assets: {}", error))?;

    let mut target_folder: Option<PathBuf> = None;
    let mut mod_name: Option<String> = None;
    let mut manifest_install_path: Option<String> = None;

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }

        let manifest_path = path.join("mod.json");
        let content = match std::fs::read_to_string(&manifest_path) {
            Ok(content) => content,
            Err(_) => continue,
        };

        let value: Value = match serde_json::from_str(&content) {
            Ok(value) => value,
            Err(_) => continue,
        };

        let stored_id = match value.get("id") {
            Some(Value::String(text)) => text.clone(),
            Some(other) => other.to_string(),
            None => continue,
        };

        if stored_id != mod_id {
            continue;
        }

        mod_name = value
            .get("name")
            .and_then(Value::as_str)
            .map(|name| name.to_string());
        manifest_install_path = value
            .get("installPath")
            .and_then(Value::as_str)
            .map(|text| text.to_string());
        target_folder = Some(path);
        break;
    }

    let folder = target_folder.ok_or_else(|| String::from("No se encontró el mod instalado"))?;

    // Carpeta instalada en el Workshop (§2): se borra sólo si pasa las
    // guardias de instalación gestionada; si no, se conserva y se
    // reporta en install_skipped (el manifiesto se borra igual).
    let mut removed_install_path: Option<String> = None;
    let mut install_skipped = true;
    if let (Some(raw_install), Some(name)) = (manifest_install_path.as_deref(), mod_name.as_deref()) {
        let candidate = PathBuf::from(raw_install);
        if remove_managed_install_folder(&candidate, name) {
            removed_install_path = Some(candidate.to_string_lossy().to_string());
            install_skipped = false;
        }
    }

    std::fs::remove_dir_all(&folder)
        .map_err(|error| format!("No se pudo borrar la carpeta del mod: {}", error))?;

    if let Some(name) = mod_name.as_deref() {
        let base_name = safe_mod_folder_name(name);
        if let Ok(shortcuts_dir) = prisma_dir().map(|dir| dir.join("shortcuts")) {
            for extension in ["lnk", "url"] {
                let shortcut = shortcuts_dir.join(format!("{}.{}", base_name, extension));
                if shortcut.exists() {
                    let _ = std::fs::remove_file(shortcut);
                }
            }
        }
    }

    Ok(UninstallResult {
        removed_manifest_path: folder.to_string_lossy().to_string(),
        removed_install_path,
        install_skipped,
    })
}

#[derive(Serialize)]
pub struct TestCheck {
    pub id: String,
    pub label: String,
    pub ok: bool,
    pub detail: String,
}

#[derive(Serialize)]
pub struct TestValidation {
    pub ok: bool,
    pub checks: Vec<TestCheck>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TestLogPayload {
    session_id: String,
    stream: String,
    line: String,
    timestamp: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TestExitPayload {
    session_id: String,
    code: Option<i32>,
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn build_check(checks: &mut Vec<TestCheck>, id: &str, label: &str, ok: bool, detail: String) {
    checks.push(TestCheck {
        id: id.to_string(),
        label: label.to_string(),
        ok,
        detail,
    });
}

fn validate_project(executable_path: &str) -> TestValidation {
    let mut checks: Vec<TestCheck> = Vec::new();
    let exe_trimmed = executable_path.trim();

    let exe_defined = !exe_trimmed.is_empty();
    build_check(
        &mut checks,
        "exe-defined",
        "Ruta del ejecutable definida",
        exe_defined,
        if exe_defined {
            exe_trimmed.to_string()
        } else {
            String::from("Falta cargar la ruta del ejecutable en el proyecto.")
        },
    );

    let exe_path = std::path::Path::new(exe_trimmed);
    let exe_exists = exe_defined && exe_path.exists();
    build_check(
        &mut checks,
        "exe-exists",
        "El ejecutable existe en disco",
        exe_exists,
        if exe_exists {
            String::from("Encontrado.")
        } else if exe_defined {
            String::from("No se encontró el archivo en la ruta indicada.")
        } else {
            String::from("Sin ruta para comprobar.")
        },
    );

    let extension = exe_path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_lowercase();
    let valid_extension = matches!(extension.as_str(), "exe" | "bat" | "cmd" | "com");
    build_check(
        &mut checks,
        "exe-extension",
        "Extensión ejecutable válida (.exe / .bat / .cmd / .com)",
        exe_exists && exe_path.is_file() && valid_extension,
        if extension.is_empty() {
            String::from("El archivo no tiene extensión.")
        } else {
            format!(".{}", extension)
        },
    );

    let working_dir_ok = exe_exists
        && exe_path
            .parent()
            .map(|parent| parent.exists())
            .unwrap_or(false);
    build_check(
        &mut checks,
        "exe-dir",
        "Carpeta de trabajo accesible",
        working_dir_ok,
        match exe_path.parent() {
            Some(parent) if working_dir_ok => parent.to_string_lossy().to_string(),
            _ => String::from("No se pudo resolver la carpeta del ejecutable."),
        },
    );

    let ok = checks.iter().all(|check| check.ok);
    TestValidation { ok, checks }
}

#[tauri::command]
fn validate_test_project(executable_path: String) -> TestValidation {
    validate_project(&executable_path)
}

fn spawn_output_reader<R: std::io::Read + Send + 'static>(
    app: tauri::AppHandle,
    session_id: String,
    stream: &'static str,
    reader: R,
) {
    std::thread::spawn(move || {
        use std::io::BufRead;

        let mut reader = std::io::BufReader::new(reader);
        let mut buffer: Vec<u8> = Vec::new();

        loop {
            buffer.clear();
            match reader.read_until(b'\n', &mut buffer) {
                Ok(0) => break,
                Ok(_) => {
                    let line = String::from_utf8_lossy(&buffer)
                        .trim_end_matches(['\r', '\n'])
                        .to_string();
                    if line.is_empty() {
                        continue;
                    }
                    let _ = app.emit(
                        "prisma-test-log",
                        TestLogPayload {
                            session_id: session_id.clone(),
                            stream: stream.to_string(),
                            line,
                            timestamp: now_millis(),
                        },
                    );
                }
                Err(_) => break,
            }
        }
    });
}

#[tauri::command]
fn run_test_session(
    app: tauri::AppHandle,
    executable_path: String,
    session_id: String,
) -> Result<u32, String> {
    let validation = validate_project(&executable_path);
    if !validation.ok {
        let failures: Vec<String> = validation
            .checks
            .iter()
            .filter(|check| !check.ok)
            .map(|check| format!("{} — {}", check.label, check.detail))
            .collect();
        return Err(format!("Validación fallida. {}", failures.join(" · ")));
    }

    let executable = PathBuf::from(executable_path.trim());
    let working_directory = executable
        .parent()
        .map(|parent| parent.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("C:\\"));

    let mut command = std::process::Command::new(&executable);
    command
        .current_dir(working_directory)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command
        .spawn()
        .map_err(|error| format!("No se pudo iniciar el mod: {}", error))?;
    let pid = child.id();

    let _ = app.emit(
        "prisma-test-log",
        TestLogPayload {
            session_id: session_id.clone(),
            stream: String::from("info"),
            line: format!("Proceso iniciado con PID {}.", pid),
            timestamp: now_millis(),
        },
    );

    if let Some(stdout) = child.stdout.take() {
        spawn_output_reader(app.clone(), session_id.clone(), "stdout", stdout);
    }
    if let Some(stderr) = child.stderr.take() {
        spawn_output_reader(app.clone(), session_id.clone(), "stderr", stderr);
    }

    let exit_app = app.clone();
    let exit_session = session_id;
    std::thread::spawn(move || {
        let code = child.wait().ok().and_then(|status| status.code());
        let _ = exit_app.emit(
            "prisma-test-exit",
            TestExitPayload {
                session_id: exit_session,
                code,
            },
        );
    });

    Ok(pid)
}

#[tauri::command]
fn stop_test_process(pid: u32) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let status = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map_err(|error| format!("No se pudo detener el proceso: {}", error))?;

        if !status.success() {
            return Err(String::from("El proceso ya no está en ejecución."));
        }

        return Ok(());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let status = std::process::Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .status()
            .map_err(|error| format!("No se pudo detener el proceso: {}", error))?;

        if !status.success() {
            return Err(String::from("El proceso ya no está en ejecución."));
        }

        Ok(())
    }
}

fn terminate_agent(pid: u32) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let status = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map_err(|error| format!("No se pudo detener el agente: {}", error))?;
        if !status.success() {
            return Ok(());
        }
        return Ok(());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let status = std::process::Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .status()
            .map_err(|error| format!("No se pudo detener el agente: {}", error))?;
        if !status.success() {
            return Ok(());
        }
        Ok(())
    }
}

fn agent_alive(pid: u32) -> bool {
    #[cfg(target_os = "windows")]
    {
        let target = pid.to_string();
        return std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {}", target), "/NH"])
            .output()
            .map(|output| {
                String::from_utf8_lossy(&output.stdout)
                    .lines()
                    .any(|line| line.split_whitespace().any(|token| token == target))
            })
            .unwrap_or(false);
    }

    #[cfg(not(target_os = "windows"))]
    {
        return std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
    }
}

fn provision_proxy_file() -> PathBuf {
    if let Ok(configured) = std::env::var("PROVISION_PROXY_LIST_PATH") {
        let configured = configured.trim();
        if !configured.is_empty() {
            return PathBuf::from(configured);
        }
    }
    PathBuf::from(r"F:\Games\Zelda Remake\Triforce\Temp\opencode\provision-proxies.txt")
}

fn normalize_proxy_entries(contents: &str) -> Vec<String> {
    let mut entries = Vec::new();
    for line in contents.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if !entries.iter().any(|entry| entry == trimmed) {
            entries.push(trimmed.to_string());
        }
    }
    entries
}

#[tauri::command]
fn save_provision_proxies(contents: String) -> Result<usize, String> {
    let path = provision_proxy_file();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("No se pudo preparar la carpeta de salidas: {}", error))?;
    }
    let entries = normalize_proxy_entries(&contents);
    let mut text = entries.join("\n");
    if !text.is_empty() {
        text.push('\n');
    }
    fs::write(&path, text)
        .map_err(|error| format!("No se pudieron guardar las salidas: {}", error))?;
    Ok(entries.len())
}

#[tauri::command]
fn provision_proxy_count() -> Result<usize, String> {
    let path = provision_proxy_file();
    if !path.is_file() {
        return Ok(0);
    }
    let contents = fs::read_to_string(&path)
        .map_err(|error| format!("No se pudieron leer las salidas: {}", error))?;
    Ok(normalize_proxy_entries(&contents).len())
}

#[tauri::command]
fn read_provision_proxies() -> Result<String, String> {
    let path = provision_proxy_file();
    if !path.is_file() {
        return Ok(String::new());
    }
    fs::read_to_string(&path)
        .map_err(|error| format!("No se pudieron leer las salidas: {}", error))
}

// Ejecuta el buscador en un hilo aparte: descarga las listas, valida con
// CONNECT real y reescribe la lista. Devuelve el resumen JSON del CLI.
#[tauri::command]
async fn harvest_provision_proxies(
    limit: Option<u32>,
    probe: Option<u32>,
    timeout_secs: Option<u32>,
) -> Result<Value, String> {
    let script = provision_harvest_script()?;
    let file = provision_proxy_file();
    let limit = limit.unwrap_or(12).clamp(1, 40);
    let probe = probe.unwrap_or(400).clamp(10, 800);
    let timeout_secs = timeout_secs.unwrap_or(6).clamp(3, 20);

    let stdout = tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let mut command = std::process::Command::new("node");
        command
            .arg(&script)
            .arg("--json")
            .arg(format!("--limit={}", limit))
            .arg(format!("--probe={}", probe))
            .arg(format!("--timeout={}", timeout_secs * 1000))
            .arg(format!("--file={}", file.display()))
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = command
            .spawn()
            .map_err(|error| format!("No se pudo iniciar el buscador de salidas: {}", error))?;
        let started = std::time::Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) => {
                    if started.elapsed() > std::time::Duration::from_secs(300) {
                        let _ = child.kill();
                        return Err(String::from(
                            "El buscador de salidas no terminó en 300 s.",
                        ));
                    }
                    std::thread::sleep(std::time::Duration::from_millis(250));
                }
                Err(error) => {
                    return Err(format!(
                        "No se pudo seguir al buscador de salidas: {}",
                        error
                    ))
                }
            }
        }

        let output = child
            .wait_with_output()
            .map_err(|error| format!("No se pudo leer la salida del buscador: {}", error))?;
        Ok(String::from_utf8_lossy(&output.stdout).to_string())
    })
    .await
    .map_err(|error| format!("El buscador de salidas falló: {}", error))??;

    let summary = stdout
        .lines()
        .rev()
        .find(|line| line.trim_start().starts_with('{'))
        .unwrap_or("")
        .trim();
    serde_json::from_str::<Value>(summary)
        .map_err(|error| format!("Salida del buscador ilegible: {}", error))
}

fn find_provision_file(relatives: &[PathBuf]) -> Option<PathBuf> {
    if let Ok(cwd) = std::env::current_dir() {
        for relative in relatives {
            let candidate = cwd.join(relative);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    if let Ok(executable) = std::env::current_exe() {
        let mut directory = executable.parent();
        for _ in 0..6 {
            if let Some(parent) = directory {
                for relative in relatives {
                    let candidate = parent.join(relative);
                    if candidate.is_file() {
                        return Some(candidate);
                    }
                }
                directory = parent.parent();
            }
        }
    }
    None
}

fn provision_agent_script() -> Result<PathBuf, String> {
    // La copia versionada en `tools/tigris/` manda: es la que viaja con el repo.
    // `Bucket Worker/` queda solo como respaldo para instalaciones antiguas que
    // todavía no tienen el agente local.
    let relatives = [
        PathBuf::from("tools").join("tigris").join("provision-agent.cjs"),
        PathBuf::from("Bucket Worker").join("provision-agent.cjs"),
    ];
    find_provision_file(&relatives).ok_or_else(|| String::from(
        "No se encontró tools/tigris/provision-agent.cjs ni Bucket Worker/provision-agent.cjs.",
    ))
}

fn provision_harvest_script() -> Result<PathBuf, String> {
    let relatives = [PathBuf::from("tools")
        .join("tigris")
        .join("proxy-harvest.cjs")];
    find_provision_file(&relatives)
        .ok_or_else(|| String::from("No se encontró tools/tigris/proxy-harvest.cjs."))
}

fn provision_agent_processes() -> Vec<u32> {
    #[cfg(target_os = "windows")]
    {
        let script = "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'provision-agent\\.cjs' } | Select-Object -ExpandProperty ProcessId";
        let output = std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", script])
            .output();
        let Ok(output) = output else { return Vec::new(); };
        return String::from_utf8_lossy(&output.stdout)
            .lines()
            .filter_map(|line| line.trim().parse::<u32>().ok())
            .collect();
    }

    #[cfg(not(target_os = "windows"))]
    {
        let output = std::process::Command::new("ps")
            .args(["-eo", "pid=,args="])
            .output();
        let Ok(output) = output else { return Vec::new(); };
        return String::from_utf8_lossy(&output.stdout)
            .lines()
            .filter_map(|line| {
                let trimmed = line.trim();
                if !trimmed.contains("provision-agent.cjs") {
                    return None;
                }
                trimmed.split_whitespace().next()?.parse::<u32>().ok()
            })
            .collect();
    }
}

#[tauri::command]
fn start_provision_agent(max_items: u32, worker_url: String, mode: Option<String>) -> Result<u32, String> {
    let lock = provision_agent_pid();
    let mut guard = lock
        .lock()
        .map_err(|_| String::from("El estado del agente de aprovisionamiento est? bloqueado."))?;

    let external = provision_agent_processes();
    if !external.is_empty() {
        if let Some(pid) = external.first().copied() {
            *guard = Some(pid);
        }
        return Err(format!(
            "Ya hay {} proceso(s) provision-agent activos (pids: {}). Det?n la corrida actual antes de iniciar otra.",
            external.len(),
            external.iter().map(|pid| pid.to_string()).collect::<Vec<_>>().join(", ")
        ));
    }

    if let Some(pid) = *guard {
        if agent_alive(pid) {
            return Ok(pid);
        }
        *guard = None;
    }

    let script = provision_agent_script()?;
    let count = max_items.clamp(1, 100);
    let run_mode = mode
        .unwrap_or_else(|| String::from("loop"))
        .trim()
        .to_ascii_lowercase();
    let mut command = std::process::Command::new("node");
    command.arg(&script);
    if run_mode == "once" {
        command.arg("--once");
    } else {
        command.arg("--loop");
    }
    command
        .arg(format!("--max-items={}", count))
        // El agente resuelve todo por `__dirname` y rutas absolutas; el cwd sólo
        // queda como contexto para procesos hijos.
        .current_dir(
            script
                .parent()
                .unwrap_or_else(|| std::path::Path::new(".")),
        )
        .stdin(std::process::Stdio::null());

    // Mismas opciones que la corrida manual del operador. Sólo se aplican si
    // el entorno no las define: un override explícito manda.
    let defaults = [
        ("PROVISION_MAIL_PROVIDER", "gmail-plus"),
        ("PROVISION_GMAIL_VERIFY_TIMEOUT_MS", "300000"),
        ("PROVISION_LOGIN_DOMAIN_ROTATIONS", "2"),
        ("PROVISION_TURNSTILE_WIDGET_WAIT_MS", "45000"),
        ("PROVISION_TURNSTILE_WAIT_MS", "180000"),
        ("PROVISION_ITEM_TIMEOUT_MS", "1500000"),
        ("PROVISION_AGENT_ID", "launcher-ui"),
    ];
    for (key, value) in defaults {
        if std::env::var_os(key).is_none() {
            command.env(key, value);
        }
    }

    // stdout/stderr a archivo: el agente ya no corre con la salida en null.
    let log_dir = provision_proxy_file()
        .parent()
        .map(|parent| parent.to_path_buf())
        .unwrap_or_else(std::env::temp_dir);
    let _ = fs::create_dir_all(&log_dir);
    let stdout = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_dir.join("provision-launcher.out.log"))
        .map(std::process::Stdio::from)
        .unwrap_or_else(|_| std::process::Stdio::null());
    let stderr = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_dir.join("provision-launcher.err.log"))
        .map(std::process::Stdio::from)
        .unwrap_or_else(|_| std::process::Stdio::null());
    command.stdout(stdout).stderr(stderr);

    if !worker_url.trim().is_empty() {
        command.env("STORAGE_WORKER_URL", worker_url.trim());
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command
        .spawn()
        .map_err(|error| format!("No se pudo iniciar el agente de aprovisionamiento: {}", error))?;
    let pid = child.id();
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    *guard = Some(pid);
    Ok(pid)
}

#[tauri::command]
fn stop_provision_agent() -> Result<bool, String> {
    let lock = provision_agent_pid();
    let mut guard = lock
        .lock()
        .map_err(|_| String::from("El estado del agente de aprovisionamiento est? bloqueado."))?;

    let mut stopped = false;
    let mut seen: Vec<u32> = Vec::new();
    if let Some(pid) = guard.take() {
        seen.push(pid);
        if agent_alive(pid) {
            let _ = terminate_agent(pid);
            stopped = true;
        }
    }
    for pid in provision_agent_processes() {
        if !seen.contains(&pid) {
            seen.push(pid);
            let _ = terminate_agent(pid);
            stopped = true;
        }
    }
    Ok(stopped)
}

#[tauri::command]
fn provision_agent_status() -> bool {
    if !provision_agent_processes().is_empty() {
        return true;
    }
    provision_agent_pid()
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().copied())
        .map(agent_alive)
        .unwrap_or(false)
}

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

// Tokens de cancelación/pausa por descarga: el bool indica si se
// conserva el .part para reanudar por rangos (pausa) o se borra (cancelar).
static CANCELLED_INSTALLS: OnceLock<Mutex<std::collections::HashMap<String, bool>>> = OnceLock::new();

fn cancelled_installs() -> &'static Mutex<std::collections::HashMap<String, bool>> {
    CANCELLED_INSTALLS.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

#[derive(Serialize)]
struct InstallResult {
    installed_path: String,
    file_count: u64,
    total_bytes: u64,
    sha256: String,
}

// Errores de disco de la instalación (§2) como códigos estables que el
// frontend traduce a mensajes amables; el resto conserva su texto.
fn map_install_io_error(error: &std::io::Error) -> String {
    match error.kind() {
        std::io::ErrorKind::PermissionDenied => "install_path_not_writable".to_string(),
        _ => match error.raw_os_error() {
            Some(112) | Some(39) | Some(28) => "disk_full".to_string(),
            Some(183) | Some(17) | Some(20) => "install_path_invalid".to_string(),
            Some(2) | Some(3) => "install_path_missing".to_string(),
            _ => error.to_string(),
        },
    }
}

fn free_space_bytes(dir: &Path) -> Option<u64> {
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let mut wide: Vec<u16> = dir.to_string_lossy().encode_utf16().collect();
    wide.push(0);
    let mut available: u64 = 0;
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        None
    } else {
        Some(available)
    }
}

// Instalación real de un mod (§2): descarga el zip del servidor con
// progreso por eventos (`install-progress`), lo verifica (tamaño y/o
// SHA-256 cuando el catálogo los publica) y lo extrae en la Carpeta
// Workshop elegida, rechazando entradas que escapen del destino.
#[tauri::command]
async fn install_mod(
    app: tauri::AppHandle,
    download_id: String,
    name: String,
    download_url: String,
    expected_sha256: Option<String>,
    expected_size: Option<u64>,
    install_path: String,
    resume: bool,
) -> Result<InstallResult, String> {
    // Token viejo (p. ej. pausar sin descarga activa y luego cancelar):
    // se descarta para que no aborte esta descarga recién iniciada.
    if let Ok(mut map) = cancelled_installs().lock() {
        map.remove(&download_id);
    }
    let url = download_url.trim().to_string();
    if url.is_empty() || !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("invalid_download_url".to_string());
    }
    if install_path.trim().is_empty() {
        return Err("missing_install_path".to_string());
    }

    let dest = PathBuf::from(&install_path).join(safe_mod_folder_name(&name));
    fs::create_dir_all(&dest).map_err(|error| map_install_io_error(&error))?;

    // Comprobación previa de disco (§2): espacio libre frente al tamaño
    // publicado (más un margen para la extracción) y escritura real en
    // el destino, antes de descargar nada.
    if let Some(expected) = expected_size {
        if let Some(free) = free_space_bytes(&dest) {
            if free < expected.saturating_add(64 * 1024 * 1024) {
                return Err("disk_full".to_string());
            }
        }
    }
    {
        let probe = dest.join(".prisma-write-probe");
        match fs::File::create(&probe) {
            Ok(_) => {
                let _ = fs::remove_file(&probe);
            }
            Err(error) => return Err(map_install_io_error(&error)),
        }
    }

    let downloads_dir = prisma_dir()?.join("downloads");
    fs::create_dir_all(&downloads_dir).map_err(|error| map_install_io_error(&error))?;
    let safe_id: String = download_id
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    let tmp_path = downloads_dir.join(format!("{}.zip.part", safe_id));

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(600))
        .build()
        .map_err(|error| error.to_string())?;
    // Reanudación por rangos (§2): si hay un .part previo y se pide
    // reanudar, se pide el resto con Range; si el servidor no lo honra
    // (responde 200 en vez de 206), se reinicia la descarga completa.
    let mut resume_offset: u64 = 0;
    let mut request = client.get(&url);
    if resume {
        if let Ok(meta) = fs::metadata(&tmp_path) {
            if meta.is_file() && meta.len() > 0 {
                resume_offset = meta.len();
                request = request.header("Range", format!("bytes={}-", resume_offset));
            }
        }
    }
    let mut response = request
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("http_{}", response.status().as_u16()));
    }
    let resumed = resume_offset > 0 && response.status().as_u16() == 206;
    let total = response
        .content_length()
        .map(|len| if resumed { len + resume_offset } else { len });

    let mut hasher = Sha256::new();
    let mut received: u64 = 0;
    let mut file;
    if resumed {
        // El hasher incluye el prefijo ya descargado: la verificación
        // final cubre el archivo completo, no sólo el tramo reanudado.
        {
            use std::io::Read;
            let mut existing = fs::File::open(&tmp_path).map_err(|error| error.to_string())?;
            let mut buffer = [0u8; 64 * 1024];
            loop {
                let count = existing.read(&mut buffer).map_err(|error| error.to_string())?;
                if count == 0 {
                    break;
                }
                hasher.update(&buffer[..count]);
            }
        }
        received = resume_offset;
        file = fs::OpenOptions::new()
            .append(true)
            .open(&tmp_path)
            .map_err(|error| map_install_io_error(&error))?;
    } else {
        file = fs::File::create(&tmp_path).map_err(|error| map_install_io_error(&error))?;
    }
    let cleanup = |path: &PathBuf| {
        let _ = fs::remove_file(path);
    };

    loop {
        let chunk = match response.chunk().await {
            Ok(Some(bytes)) => bytes,
            Ok(None) => break,
            Err(error) => {
                // Se conserva el .part: el reintento automático y la
                // reanudación manual continúan desde este punto.
                return Err(error.to_string());
            }
        };
        let stop_mode = cancelled_installs()
            .lock()
            .map(|mut map| map.remove(&download_id))
            .unwrap_or(None);
        if let Some(keep_partial) = stop_mode {
            if keep_partial {
                return Err("paused".to_string());
            }
            cleanup(&tmp_path);
            return Err("cancelled".to_string());
        }
        hasher.update(&chunk);
        use std::io::Write;
        if let Err(error) = file.write_all(&chunk) {
            return Err(map_install_io_error(&error));
        }
        received += chunk.len() as u64;
        if let Some(expected) = expected_size {
            if received > expected {
                cleanup(&tmp_path);
                return Err("size_exceeded".to_string());
            }
        }
        let _ = app.emit(
            "install-progress",
            json!({ "id": download_id, "received": received, "total": total }),
        );
    }
    drop(file);

    if let Some(expected) = expected_size {
        if received != expected {
            cleanup(&tmp_path);
            return Err("size_mismatch".to_string());
        }
    }
    let actual_hash = hex_lower(&hasher.finalize());
    if let Some(expected) = expected_sha256.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        if actual_hash != expected.to_lowercase() {
            cleanup(&tmp_path);
            return Err("hash_mismatch".to_string());
        }
    }

    // Extracción segura: sin rutas absolutas ni `..` fuera del destino.
    // Si el destino ya tiene archivos (parche de actualización sobre
    // una instalación existente), se extrae primero a un temporal
    // hermano y sólo con la extracción completa y verificada se aplica
    // como overlay; si algo falla, lo instalado queda intacto.
    const MAX_UNCOMPRESSED: u64 = 2 * 1024 * 1024 * 1024;
    let dest_has_files = fs::read_dir(&dest)
        .map(|mut entries| entries.next().is_some())
        .unwrap_or(false);
    let staging_path: Option<PathBuf> = if dest_has_files {
        let staging_name = format!(
            "{}.staging-{}",
            dest.file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| "mod".to_string()),
            safe_id
        );
        dest.parent().map(|parent| parent.join(&staging_name))
    } else {
        None
    };
    let extract_root = staging_path.clone().unwrap_or_else(|| dest.clone());
    if let Some(staging) = &staging_path {
        let _ = fs::remove_dir_all(staging);
        fs::create_dir_all(staging).map_err(|error| error.to_string())?;
    }

    let extraction: Result<u64, String> = (|| {
        let archive_file = fs::File::open(&tmp_path).map_err(|error| error.to_string())?;
        let mut archive = zip::ZipArchive::new(archive_file).map_err(|error| error.to_string())?;
        let mut uncompressed_total: u64 = 0;
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index).map_err(|error| error.to_string())?;
            uncompressed_total += entry.size();
            if uncompressed_total > MAX_UNCOMPRESSED {
                return Err("archive_too_large".to_string());
            }
            let Some(entry_path) = entry.enclosed_name().map(|path| path.to_path_buf()) else {
                return Err("unsafe_entry".to_string());
            };
            let out_path = extract_root.join(&entry_path);
            if entry.is_dir() {
                fs::create_dir_all(&out_path).map_err(|error| map_install_io_error(&error))?;
            } else {
                if let Some(parent) = out_path.parent() {
                    fs::create_dir_all(parent).map_err(|error| map_install_io_error(&error))?;
                }
                let mut out_file = fs::File::create(&out_path).map_err(|error| map_install_io_error(&error))?;
                std::io::copy(&mut entry, &mut out_file).map_err(|error| map_install_io_error(&error))?;
            }
        }
        Ok(archive.len() as u64)
    })();
    let file_count = match extraction {
        Ok(count) => count,
        Err(error) => {
            if let Some(staging) = &staging_path {
                let _ = fs::remove_dir_all(staging);
            }
            cleanup(&tmp_path);
            return Err(error);
        }
    };
    if let Some(staging) = &staging_path {
        if let Err(error) = overlay_copy_dir(staging, &dest) {
            let _ = fs::remove_dir_all(staging);
            cleanup(&tmp_path);
            return Err(error);
        }
        let _ = fs::remove_dir_all(staging);
    }
    cleanup(&tmp_path);

    Ok(InstallResult {
        installed_path: dest.to_string_lossy().to_string(),
        file_count,
        total_bytes: received,
        sha256: actual_hash,
    })
}

// Aplica el contenido extraído de un parche sobre la instalación
// existente, sobrescribiendo archivos sin borrar los que el parche
// no trae (semántica de update parcial del catálogo).
fn overlay_copy_dir(source: &Path, target: &Path) -> Result<(), String> {
    for entry in fs::read_dir(source).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let entry_path = entry.path();
        let out_path = target.join(entry.file_name());
        if entry.file_type().map_err(|error| error.to_string())?.is_dir() {
            fs::create_dir_all(&out_path).map_err(|error| error.to_string())?;
            overlay_copy_dir(&entry_path, &out_path)?;
        } else {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            fs::copy(&entry_path, &out_path).map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
fn cancel_install(download_id: String, keep_partial: bool) {
    if let Ok(mut map) = cancelled_installs().lock() {
        map.insert(download_id, keep_partial);
    }
}

// ---------------------------------------------------------------------------
// Auto-updater portable: manifiesto JSON (versión + url + sha256), descarga
// verificada a `updates/` junto al ejecutable y reemplazo al aplicar. El
// launcher es portable (sin instalador): el exe descargado reemplaza al
// actual conservando una copia `.bak`.
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone)]
struct UpdateManifest {
    version: String,
    #[serde(default)]
    notes: String,
    url: String,
    sha256: String,
    #[serde(default)]
    mandatory: bool,
}

#[derive(Serialize)]
struct UpdateCheckResult {
    #[serde(rename = "currentVersion")]
    current_version: String,
    #[serde(rename = "latestVersion")]
    latest_version: String,
    #[serde(rename = "hasUpdate")]
    has_update: bool,
    notes: String,
    url: String,
    sha256: String,
    mandatory: bool,
    #[serde(rename = "stagedVersion")]
    staged_version: Option<String>,
}

fn version_segments(version: &str) -> Vec<u64> {
    version
        .split(|c: char| !c.is_ascii_digit())
        .filter(|part| !part.is_empty())
        .map(|part| part.parse::<u64>().unwrap_or(0))
        .collect()
}

fn version_is_newer(current: &str, candidate: &str) -> bool {
    let current_parts = version_segments(current);
    let candidate_parts = version_segments(candidate);
    for index in 0..candidate_parts.len().max(current_parts.len()) {
        let candidate_part = candidate_parts.get(index).copied().unwrap_or(0);
        let current_part = current_parts.get(index).copied().unwrap_or(0);
        if candidate_part != current_part {
            return candidate_part > current_part;
        }
    }
    false
}

fn updates_dir() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    let dir = exe
        .parent()
        .ok_or_else(|| "no_exe_dir".to_string())?
        .join("updates");
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

fn staged_exe_path() -> Result<PathBuf, String> {
    Ok(updates_dir()?.join("prisma-launcher.new.exe"))
}

fn staged_manifest_path() -> Result<PathBuf, String> {
    Ok(updates_dir()?.join("manifest.json"))
}

fn read_staged_version() -> Option<String> {
    let path = staged_manifest_path().ok()?;
    let raw = fs::read_to_string(path).ok()?;
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    parsed.get("version")?.as_str().map(|value| value.to_string())
}

#[tauri::command]
fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
async fn check_for_update(manifest_url: String) -> Result<UpdateCheckResult, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|error| error.to_string())?;
    let response = client
        .get(&manifest_url)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("http_{}", response.status().as_u16()));
    }
    let manifest: UpdateManifest = response
        .json()
        .await
        .map_err(|error| error.to_string())?;
    let current = env!("CARGO_PKG_VERSION").to_string();
    let staged = staged_exe_path().map(|path| path.exists()).unwrap_or(false);
    Ok(UpdateCheckResult {
        has_update: version_is_newer(&current, &manifest.version),
        latest_version: manifest.version.clone(),
        current_version: current,
        notes: manifest.notes,
        url: manifest.url,
        sha256: manifest.sha256,
        mandatory: manifest.mandatory,
        staged_version: if staged { read_staged_version() } else { None }
    })
}

#[tauri::command]
async fn download_update(url: String, sha256: String, version: String) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(300))
        .build()
        .map_err(|error| error.to_string())?;
    let response = client
        .get(&url)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("http_{}", response.status().as_u16()));
    }
    let bytes = response.bytes().await.map_err(|error| error.to_string())?;
    let actual = {
        let mut hasher = Sha256::new();
        hasher.update(&bytes);
        hex_lower(&hasher.finalize())
    };
    if actual != sha256.trim().to_lowercase() {
        return Err("hash_mismatch".to_string());
    }

    let dir = updates_dir()?;
    let tmp_path = dir.join("prisma-launcher.new.exe.tmp");
    let staged_path = staged_exe_path()?;
    fs::write(&tmp_path, &bytes).map_err(|error| error.to_string())?;
    fs::rename(&tmp_path, &staged_path).map_err(|error| error.to_string())?;
    let sidecar = json!({
        "version": version,
        "sha256": sha256.trim().to_lowercase(),
        "url": url
    });
    fs::write(
        staged_manifest_path()?,
        serde_json::to_string_pretty(&sidecar).map_err(|error| error.to_string())?
    )
    .map_err(|error| error.to_string())?;
    Ok(version)
}

fn hex_lower(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{:02x}", byte)).collect()
}

#[tauri::command]
fn get_staged_update() -> Option<UpdateManifest> {
    let staged = staged_exe_path().ok()?;
    if !staged.exists() {
        return None;
    }
    let raw = fs::read_to_string(staged_manifest_path().ok()?).ok()?;
    serde_json::from_str(&raw).ok()
}

#[tauri::command]
fn discard_staged_update() -> bool {
    let mut removed = false;
    if let Ok(path) = staged_exe_path() {
        removed = fs::remove_file(path).is_ok() || removed;
    }
    if let Ok(path) = staged_manifest_path() {
        removed = fs::remove_file(path).is_ok() || removed;
    }
    removed
}

#[tauri::command]
fn apply_staged_update(app: tauri::AppHandle) -> Result<(), String> {
    let staged = staged_exe_path()?;
    if !staged.exists() {
        return Err("no_staged_update".to_string());
    }
    // Re-verificar el hash contra el manifiesto guardado antes de tocar nada.
    let manifest_raw = fs::read_to_string(staged_manifest_path()?).map_err(|e| e.to_string())?;
    let manifest: Value = serde_json::from_str(&manifest_raw).map_err(|e| e.to_string())?;
    let expected = manifest
        .get("sha256")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_lowercase();
    let bytes = fs::read(&staged).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    if hex_lower(&hasher.finalize()) != expected {
        return Err("hash_mismatch".to_string());
    }

    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let backup = exe.with_extension("exe.bak");
    let _ = fs::remove_file(&backup);
    fs::rename(&exe, &backup).map_err(|e| e.to_string())?;
    if let Err(error) = fs::copy(&staged, &exe) {
        let _ = fs::rename(&backup, &exe);
        return Err(error.to_string());
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    std::process::Command::new(&exe)
        .args(&args)
        .spawn()
        .map_err(|e| e.to_string())?;
    app.exit(0);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
// WebView2 Evergreen (§7): el portable necesita el runtime; si falta,
// avisamos con un diálogo y salimos limpios en vez de crear ventanas
// contra un webview inexistente. Se detecta por el cliente EdgeUpdate
// (pv = versión instalada), ruta WOW6432Node y ruta directa.
fn webview2_runtime_present() -> bool {
    const CLIENT_GUID: &str = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    for hive in [
        r"HKLM\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\",
        r"HKLM\SOFTWARE\Microsoft\EdgeUpdate\Clients\",
    ] {
        let key = format!("{}{}", hive, CLIENT_GUID);
        if let Ok(out) = std::process::Command::new("reg").args(["query", &key, "/v", "pv"]).output() {
            if out.status.success() && String::from_utf8_lossy(&out.stdout).contains("REG_SZ") {
                return true;
            }
        }
    }
    false
}

fn show_webview2_missing_dialog() {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
    let text: Vec<u16> = "Prisma Launcher necesita el runtime Microsoft Edge WebView2, que no se encontró en este equipo.\n\nInstálalo desde https://developer.microsoft.com/microsoft-edge/webview2/ y vuelve a abrir el launcher."
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let caption: Vec<u16> = "Prisma Launcher".encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        MessageBoxW(std::ptr::null_mut(), text.as_ptr(), caption.as_ptr(), MB_OK | MB_ICONERROR);
    }
}

pub fn run() {
    if !webview2_runtime_present() {
        show_webview2_missing_dialog();
        std::process::exit(1);
    }
    capture_recover_link_from_args();
    tauri::Builder::default()
        // Debe ser el primero: una segunda instancia (p. ej. al abrir el
        // enlace del correo) reenvía sus argumentos a la ventana ya abierta.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            for arg in argv.iter().skip(1) {
                if !arg.starts_with("prisma://") {
                    continue;
                }
                if let Ok(mut slot) = recover_link_slot().lock() {
                    *slot = Some(arg.clone());
                }
                let _ = app.emit("recover-link", arg.clone());
                if let Some(main) = app.get_webview_window("main") {
                    let _ = main.set_focus();
                }
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let salt_path = prisma_dir()
                .map_err(|error| std::io::Error::new(std::io::ErrorKind::Other, error))?
                .join("stronghold.salt");
            app.handle()
                .plugin(tauri_plugin_stronghold::Builder::with_argon2(&salt_path).build())
                .map_err(|error| {
                    std::io::Error::new(std::io::ErrorKind::Other, error.to_string())
                })?;

            let state = build_state()
                .map_err(|error| std::io::Error::new(std::io::ErrorKind::Other, error))?;

            // La ventana de setup se declara en tauri.conf.json (oculta) y
            // sólo se muestra: crearla aquí con WebviewWindowBuilder hacía
            // panicar el primer arranque (WebView2 0x8007139F al crear el
            // segundo webview durante el hook de setup).
            if state.needs_setup {
                if let Some(setup) = app.get_webview_window("setup") {
                    setup.show()?;
                    setup.set_focus()?;
                }
            } else if let Some(main) = app.get_webview_window("main") {
                main.show()?;
                main.set_focus()?;
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            greet,
            install_mod,
            cancel_install,
            get_app_version,
            check_for_update,
            download_update,
            get_staged_update,
            discard_staged_update,
            apply_staged_update,
            list_directory,
            get_drives,
            get_special_folders,
            path_exists,
            create_workshop_folder,
            delete_workshop_folder,
            workshop_folder_status,
            read_file_as_data_url,
            save_installed_mod,
            get_installed_mods,
            launch_executable,
            launch_mod,
            validate_test_project,
            run_test_session,
            stop_test_process,
            create_mod_shortcut,
            uninstall_mod,
            initialize_launcher,
            save_user_name,
            accept_terms,
            resize_setup_window,
            save_background_image,
            get_window_label,
            start_window_drag,
            complete_setup,
            exit_app,
            save_secret,
            load_secret,
            delete_secret,
            read_file_chunk,
            get_file_size,
            start_provision_agent,
            stop_provision_agent,
            provision_agent_status,
            save_provision_proxies,
            provision_proxy_count,
            read_provision_proxies,
            harvest_provision_proxies,
            take_recover_link
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
