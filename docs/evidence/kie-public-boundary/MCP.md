# MCP response-path inventory

November 23, 2026. Source tracing, not 72 paid or mutating live executions.

Every registration uses the shared authentication wrapper and error formatter. Detailed application errors remain intentional. User text, prompts, filenames, reports and generated content are not censored if they contain a provider name.

| Tool | Response producer |
| --- | --- |
| get_me | `account.getMe` |
| get_catalog | `workflows.getCatalog` |
| list_workflows | `workflows.listWorkflows` |
| get_workflow | `workflows.getWorkflow` |
| inspect_workflow_node | `workflows.inspectWorkflowNode` |
| create_workflow | `workflows.createWorkflow` |
| save_workflow | `workflows.saveWorkflow` |
| edit_workflow_graph | `workflows.getWorkflow, workflows.applyGraphOperations` |
| rename_workflow | `workflows.renameWorkflow` |
| delete_workflow | `workflows.deleteWorkflow` |
| copy_workflow | `workflows.copyWorkflow` |
| publish_workflow | `workflows.publishWorkflow` |
| browse_marketplace | `workflows.browseMarketplace` |
| get_shared_workflow | `workflows.getSharedWorkflow` |
| report_workflow | `workflows.reportWorkflow` |
| validate_workflow | `preflight.validateWorkflow` |
| quote_node | `generation.quoteNode` |
| run_node | `generation.runNode` |
| get_run | `generation.getRun` |
| list_workflow_runs | `generation.listWorkflowRuns` |
| get_video_edit | `videoEdit.getVideoEdit` |
| edit_video_edit | `videoEdit.editVideoEdit` |
| get_video_edit_frame | `videoEdit.getVideoEditFrame` |
| render_video_edit | `videoEdit.renderVideoEdit` |
| get_video_edit_render | `videoEdit.getVideoEditRender` |
| cancel_video_edit_render | `videoEdit.cancelVideoEditRender` |
| start_video_edit_transcription | `transcription.startVedTranscription` |
| list_account_video_edit_transcription_recovery | `transcription.listAccountVedTranscriptionRecovery` |
| list_video_edit_transcriptions | `transcription.listVedTranscriptions` |
| get_video_edit_transcription | `transcription.getVedTranscription` |
| cancel_video_edit_transcription | `transcription.minimalVedTranscriptionRecovery, transcription.cancelVedTranscription` |
| discard_video_edit_transcription | `transcription.minimalVedTranscriptionRecovery, transcription.discardVedTranscription` |
| apply_video_edit_transcription | `transcription.applyVedTranscription` |
| acquire_video_edit_font | `vedFonts.acquireVedFont` |
| list_video_edit_fonts | `vedFonts.listVedFonts` |
| delete_video_edit_font | `vedFonts.deleteVedFontRef` |
| search_sound_catalog | `soundFavorites.searchSoundCatalog` |
| list_sound_favorites | `soundFavorites.listSoundFavorites` |
| favorite_sound | `soundFavorites.addSoundFavorite` |
| unfavorite_sound | `soundFavorites.removeSoundFavorite` |
| clear_sound_favorites | `soundFavorites.clearSoundFavorites` |
| list_node_runs | `generation.listNodeRuns` |
| upload_asset | `assets.receiveUploadedAsset` |
| open_upload_panel | `static upload panel resource` |
| list_assets | `assets.listAssets` |
| get_asset_references | `assets.getAssetReferences` |
| get_asset_download_url | `assets.getAssetDownloadUrl` |
| view_asset | `assets.getAssetDownloadUrl` |
| delete_asset | `assets.deleteAsset` |
| reuse_asset | `assets.reuseAsset` |
| save_asset_to_files | `assets.saveAssetToFiles` |
| get_media_info | `assets.getMediaInfo` |
| save_annotation | `annotations.saveAnnotation` |
| get_balance | `billing.getBalance` |
| get_billing_catalog | `billing.getBillingCatalog` |
| create_checkout | `billing.createCheckout` |
| reconcile_checkout | `billing.reconcileCheckout` |
| reconcile_pending_checkouts | `billing.reconcilePendingCheckouts` |
| create_card_setup | `billing.createCardSetup` |
| get_subscription | `billing.getSubscription` |
| cancel_subscription | `billing.cancelSubscription` |
| get_order | `billing.getOrder` |
| list_purchases | `billing.listWorkflowPurchases` |
| get_credit_history | `billing.listCreditHistory` |
| get_creator_earnings | `billing.getCreatorEarningsSummary` |
| get_creator_impact | `billing.getCreatorImpact` |
| create_creator_connect | `billing.createCreatorConnect` |
| list_reports | `adminOps.listReports` |
| unpublish_workflow | `adminOps.unpublishWorkflow` |
| suspend_user | `adminOps.suspendUser` |
| list_refund_attempts | `billing.listRefundAttemptsAdmin` |
| process_admin_refund | `billing.processAdminRefundForUser` |

The protocol fixture now checks discovery schemas for every supported revision, unauthenticated calls to all 72 tools, and non-object argument rejection for all 72 through a synthetic verified-subject transport. The latter tests schema rejection before account resolution, not successful production OAuth or business execution. The database is deliberately unreachable.

Source tracing covered workflow/graph DTOs, catalog and inspection projection, quote/run/history outputs, owned storage and inline-image paths, video editor documents/render status, transcription job DTOs, font/license notices, sound catalog/favorites, account identity, billing/purchase/credit-history DTOs, admin reports/refunds, and the shared error formatter. No additional automatic generation-provider identity path was found beyond the fixed shared projections. Future DTO fields and arbitrary stored user content remain outside a blanket no-string guarantee.
