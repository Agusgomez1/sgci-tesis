-- Execute after migrations as their owner: psql -v app_role=sgci_app -f permissions.sql
GRANT USAGE ON SCHEMA sgci TO :"app_role";
GRANT SELECT ON sgci.schema_migrations TO :"app_role";
GRANT SELECT ON sgci.users TO :"app_role";
GRANT UPDATE(id) ON sgci.users TO :"app_role";
GRANT INSERT(id, username, display_name, password_hash) ON sgci.users TO :"app_role";
GRANT UPDATE(username, display_name, active, password_hash) ON sgci.users TO :"app_role";
GRANT SELECT, INSERT, UPDATE ON sgci.sessions, sgci.login_limits TO :"app_role";
GRANT SELECT ON sgci.products TO :"app_role";
GRANT INSERT(id, code, name, description, price, minimum_stock, barcode) ON sgci.products TO :"app_role";
GRANT UPDATE(code, name, description, price, minimum_stock, active, barcode) ON sgci.products TO :"app_role";
GRANT SELECT ON sgci.stock_adjustments, sgci.stock_movements TO :"app_role";
GRANT INSERT(id, product_id, responsible_id, product_code, product_name, username, display_name,
  previous_stock, expected_version, counted_stock, reason) ON sgci.stock_adjustments TO :"app_role";
GRANT EXECUTE ON FUNCTION sgci.confirm_stock_adjustment(uuid, uuid) TO :"app_role";
GRANT SELECT ON sgci.sales, sgci.sale_revisions, sgci.sale_lines, sgci.payments, sgci.refunds TO :"app_role";
GRANT EXECUTE ON FUNCTION sgci.prepare_sale(uuid, uuid, uuid, jsonb) TO :"app_role";
GRANT EXECUTE ON FUNCTION sgci.fix_sale_for_collection(uuid, uuid, uuid) TO :"app_role";
GRANT EXECUTE ON FUNCTION sgci.start_cash_payment(uuid, uuid, uuid) TO :"app_role";
GRANT EXECUTE ON FUNCTION sgci.receive_cash_payment(uuid, uuid, uuid, boolean) TO :"app_role";
GRANT EXECUTE ON FUNCTION sgci.consolidate_cash_sale(uuid, uuid) TO :"app_role";
GRANT EXECUTE ON FUNCTION sgci.record_cash_consolidation_failure(uuid, uuid, uuid) TO :"app_role";
GRANT EXECUTE ON FUNCTION sgci.cancel_sale(uuid, uuid, uuid, uuid, boolean) TO :"app_role";
GRANT EXECUTE ON FUNCTION sgci.resolve_cash_sale(uuid, uuid, uuid) TO :"app_role";
GRANT EXECUTE ON FUNCTION sgci.record_refund(uuid, uuid, uuid, numeric, date, text, boolean, text, text) TO :"app_role";
GRANT EXECUTE ON FUNCTION sgci.cancel_refunded_sale(uuid, uuid, uuid, uuid, uuid, boolean) TO :"app_role";
GRANT SELECT ON sgci.expenses TO :"app_role";
GRANT EXECUTE ON FUNCTION sgci.record_expense(uuid, uuid, date, text, numeric) TO :"app_role";
GRANT EXECUTE ON FUNCTION sgci.void_expense(uuid, uuid, boolean) TO :"app_role";
