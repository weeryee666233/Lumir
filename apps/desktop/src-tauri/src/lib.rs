mod mcp;
mod s3;
mod vault;
mod web_clipper;
mod webdav;

use std::sync::Arc;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Arc::new(mcp::McpServerState::default()))
        .setup(|app| {
            mcp::init_mcp_server(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            vault::vault_get_status,
            vault::vault_set_path,
            vault::vault_open_in_explorer,
            vault::vault_load_db,
            vault::vault_save_db,
            vault::vault_sync_markdown_mirrors,
            vault::vault_clear_sidecars,
            vault::vault_clear,
            vault::vault_put_asset,
            vault::vault_get_asset,
            vault::vault_delete_asset,
            vault::vault_list_asset_ids,
            vault::vault_get_page_strokes,
            vault::vault_put_page_strokes,
            vault::vault_list_annotated_pages,
            vault::vault_delete_view_annotations,
            vault::vault_get_pdf_text,
            vault::vault_put_pdf_text,
            vault::vault_list_backups,
            vault::vault_read_backup,
            vault::vault_read_sync_base,
            vault::vault_write_sync_base,
            vault::vault_check_external_change,
            vault::vault_save_external_backup,
            webdav::webdav_get_config,
            webdav::webdav_set_config,
            webdav::webdav_test_connection,
            webdav::webdav_sync_now,
            mcp::mcp_get_status,
            mcp::mcp_update_config,
            mcp::mcp_generate_token,
            mcp::mcp_set_frontend_ready,
            mcp::mcp_respond,
            mcp::mcp_get_logs,
            mcp::mcp_clear_logs,
            mcp::mcp_focus_window,
            web_clipper::web_clip_fetch_url,
            web_clipper::web_research_http_request,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
