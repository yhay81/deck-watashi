WITH clean_events AS (
  SELECT name,session_hash,deck_id,day FROM product_events WHERE is_qa = 0
),
deck_depth AS (
  SELECT deck_id,
    COUNT(DISTINCT CASE WHEN name='deck_opened' THEN session_hash END) AS viewers,
    COUNT(DISTINCT CASE WHEN name='list_copied' THEN session_hash END) AS copiers,
    COUNT(DISTINCT CASE WHEN name='reacted' THEN session_hash END) AS reactors
  FROM clean_events WHERE deck_id IS NOT NULL GROUP BY deck_id
)
SELECT
  COUNT(DISTINCT CASE WHEN name='visited' THEN session_hash END) AS visitors,
  COUNT(DISTINCT CASE WHEN name='searched' THEN session_hash END) AS searchers,
  COUNT(DISTINCT CASE WHEN name='deck_created' THEN session_hash END) AS creators,
  COUNT(DISTINCT CASE WHEN name='deck_opened' THEN session_hash END) AS viewers,
  COUNT(DISTINCT CASE WHEN name='list_copied' THEN session_hash END) AS copiers,
  COUNT(DISTINCT CASE WHEN name='reacted' THEN session_hash END) AS reactors,
  COUNT(DISTINCT CASE WHEN name='source_opened' THEN session_hash END) AS source_users,
  COUNT(DISTINCT CASE WHEN name='returned' THEN session_hash END) AS returned,
  (SELECT COUNT(*) FROM decks WHERE is_qa=0 AND status='active') AS active_decks,
  (SELECT COUNT(*) FROM decks WHERE is_qa=0 AND status='hidden') AS hidden_decks,
  (SELECT COUNT(*) FROM reports WHERE is_qa=0) AS reports,
  (SELECT COUNT(*) FROM deck_depth WHERE viewers>=3) AS decks_with_three_viewers,
  (SELECT COUNT(*) FROM deck_depth WHERE copiers>=2) AS decks_with_two_copiers,
  (SELECT COUNT(*) FROM deck_depth WHERE viewers>=3 AND copiers>=2) AS qualified_decks
FROM clean_events;

