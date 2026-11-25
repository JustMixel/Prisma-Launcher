use base64::Engine;
use iota_stronghold::Client;
use keyring::Entry;
use rand_core::{OsRng, RngCore};
use std::{env, fs, path::PathBuf};
use tauri_plugin_stronghold::{
    kdf::KeyDerivation,
    stronghold::Stronghold as Vault,
};

const CLIENT_PATH: &[u8] = b"prisma-fileserver";
const KEYRING_SERVICE: &str = "PrismaLauncher";
const KEYRING_USER: &str = "stronghold-master";

fn prisma_dir() -> Result<PathBuf, String> {
    let base = env::var("LOCALAPPDATA")
        .or_else(|_| env::var("USERPROFILE"))
        .unwrap_or_else(|_| String::from("C:\\Users\\User"));
    let root = PathBuf::from(base).join(".prisma");
    fs::create_dir_all(root.join("assets"))
        .map_err(|error| format!("no se pudo crear .prisma: {}", error))?;
    Ok(root)
}

fn master_password() -> Result<String, String> {
    let entry = Entry::new(KEYRING_SERVICE, KEYRING_USER)
        .map_err(|error| format!("credencial maestra: {}", error))?;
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
        .map_err(|error| format!("guardar clave maestra: {}", error))?;
    Ok(password)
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
        .map_err(|error| format!("crear cliente Stronghold: {}", error))
}

fn main() -> Result<(), String> {
    let mut args = env::args().skip(1);
    let file = args
        .next()
        .ok_or_else(|| String::from("uso: import_fileserver_secret <archivo> [clave]"))?;
    let key = args.next().unwrap_or_else(|| String::from("fileserver"));

    let value = fs::read_to_string(&file)
        .map_err(|error| format!("leer {}: {}", file, error))?;
    let value = value.trim().to_string();

    let root = prisma_dir()?;
    let password = master_password()?;
    let hash = KeyDerivation::argon2(&password, &root.join("stronghold.salt"));
    let stronghold = Vault::new(root.join("vault.stronghold"), hash)
        .map_err(|error| format!("abrir cofre: {}", error))?;
    let client = vault_client(&stronghold)?;
    client
        .store()
        .insert(key.as_bytes().to_vec(), value.as_bytes().to_vec(), None)
        .map_err(|error| format!("guardar secreto: {}", error))?;
    stronghold
        .save()
        .map_err(|error| format!("persistir cofre: {}", error))?;

    println!("secreto '{}' importado a Stronghold", key);
    Ok(())
}
