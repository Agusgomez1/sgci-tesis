-- Registration time is immutable; UUID breaks ties without OFFSET pagination.
CREATE INDEX sales_registered_page ON sgci.sales(created_at DESC, id DESC);
CREATE INDEX sales_state_registered_page ON sgci.sales(state, created_at DESC, id DESC);
