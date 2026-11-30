import { useEffect } from 'react'
import ChatAvatar from './ChatAvatar'
import ChatIcon from './ChatIcon'
import { ContactsList } from '../../contact'
import { ProfileAvatar } from '../../profile'

function getChatPreview(chat) {
  if (Array.isArray(chat?.messages) && chat.messages.length > 0) {
    const lastMessage = chat.messages[chat.messages.length - 1]
    if (lastMessage) {
      if (lastMessage.deleted_at || lastMessage.is_deleted) {
        return 'Pesan telah dihapus'
      }
      const text = lastMessage.text ?? lastMessage.body
      if (typeof text === 'string' && text.trim()) {
        return text
      }
      if (Array.isArray(lastMessage.attachments) && lastMessage.attachments.length > 0) {
        return lastMessage.attachments[0]?.name || 'Lampiran'
      }
      if (lastMessage.decryptFailed) {
        return lastMessage.decryptError || 'Pesan terenkripsi'
      }
    }
  }

  const lastMsg = chat?.last_message || chat?.lastMessage || chat?.latest_message
  if (lastMsg && typeof lastMsg === 'object') {
    if (lastMsg.deleted_at || lastMsg.is_deleted) {
      return 'Pesan telah dihapus'
    }
    const text = lastMsg.text ?? lastMsg.body ?? lastMsg.message ?? lastMsg.content
    if (typeof text === 'string' && text.trim()) {
      return text
    }
    if (Array.isArray(lastMsg.attachments) && lastMsg.attachments.length > 0) {
      return lastMsg.attachments[0]?.name || 'Lampiran'
    }
  }

  if (typeof chat?.last_message_text === 'string' && chat.last_message_text.trim()) {
    return chat.last_message_text
  }
  if (typeof chat?.last_message_body === 'string' && chat.last_message_body.trim()) {
    return chat.last_message_body
  }

  if (chat?.preview) {
    return chat.preview
  }

  return 'Belum ada pesan'
}

function getChatTime(chat) {
  if (Array.isArray(chat?.messages) && chat.messages.length > 0) {
    const lastMessage = chat.messages[chat.messages.length - 1]
    if (lastMessage?.time) {
      return lastMessage.time
    }
  }
  return chat?.time || ''
}

function ChatSidebar({
  chats,
  contacts,
  filteredChats,
  archivedChats,
  isLoading,
  loadError,
  activeId,
  filter,
  search,
  showConversations,
  isProfileExpanded,
  profileInitials,
  profileAvatarUrl,
  onAvatarImageError,
  activeView,
  onFilterChange,
  onViewChange,
  onNewChat,
  onAddContact,
  contactRequests,
  outgoingContactRequests,
  groupInvitations,
  onRespondToContactRequest,
  onRespondToGroupInvitation,
  onRemoveContact,
  onRetryLoad,
  onRestoreChat,
  onClearFilter,
  onSearchChange,
  onSelectChat,
  onSelectContact,
  onProfileClick,
}) {
  const unreadTotal = chats.filter((chat) => !chat.archived && chat.unread > 0).length
  const outgoingRequestCount = outgoingContactRequests.length

  useEffect(() => {
    function handleSearchShortcut(event) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        const searchInput = [...document.querySelectorAll('.conversations input[type="search"]')]
          .find((input) => input.getClientRects().length > 0)
        if (searchInput) {
          event.preventDefault()
          searchInput.focus()
        }
      }
    }

    window.addEventListener('keydown', handleSearchShortcut)
    return () => window.removeEventListener('keydown', handleSearchShortcut)
  }, [])

  return (
    <>
      <aside className="nav-rail" aria-label="Navigasi utama">
        <button className="brand-mark" type="button" aria-label="Kembali ke pesan" onClick={() => onViewChange('chats')}>
          <ChatIcon name="message" size={22} />
        </button>
        <nav className="rail-nav">
          <button
            className={`rail-button${activeView === 'chats' ? ' active' : ''}`}
            type="button"
            aria-label="Pesan"
            aria-current={activeView === 'chats' ? 'page' : undefined}
            onClick={() => onViewChange('chats')}
          >
            <ChatIcon name="message" />
          </button>
          <button
            className={`rail-button${activeView === 'contacts' ? ' active' : ''}`}
            type="button"
            aria-label={outgoingRequestCount > 0
              ? `Kontak, ${outgoingRequestCount} menunggu persetujuan`
              : 'Kontak'}
            aria-current={activeView === 'contacts' ? 'page' : undefined}
            onClick={() => onViewChange('contacts')}
          >
            <ChatIcon name="users" />
            {outgoingRequestCount > 0 && (
              <span
                className="contact-request-badge"
                aria-label={`${outgoingRequestCount} permintaan menunggu persetujuan`}
              >
                {outgoingRequestCount}
              </span>
            )}
          </button>
          <button
            className={`rail-button${activeView === 'archive' ? ' active' : ''}`}
            type="button"
            aria-label="Arsip"
            aria-current={activeView === 'archive' ? 'page' : undefined}
            onClick={() => onViewChange('archive')}
          >
            <ChatIcon name="archive" />
          </button>
          <button
            className="avatar avatar-profile profile-rail-trigger"
            type="button"
            aria-label="Buka profil pribadi"
            aria-expanded={isProfileExpanded}
            aria-controls="personal-profile-panel"
            onClick={onProfileClick}
          >
            <ProfileAvatar
              src={profileAvatarUrl}
              initials={profileInitials}
              onExpired={onAvatarImageError}
            />
          </button>
        </nav>
      </aside>

      <aside className={`conversations${showConversations ? ' conversations-mobile-open' : ''}${activeView === 'contacts' ? ' contacts-view' : ''}`}>
        <div className="conversation-heading">
          <div>
            <span className="eyebrow">{activeView === 'contacts' ? 'JARINGAN KAMU' : activeView === 'archive' ? 'TERSIMPAN' : 'RUANG KAMU'}</span>
            <h1>{activeView === 'contacts' ? 'Kontak' : activeView === 'archive' ? 'Arsip' : 'Pesan'}</h1>
          </div>
          <div className="conversation-heading-actions">
            <button
              className={`icon-button mobile-list-action${isProfileExpanded ? ' active' : ''}`}
              type="button"
              aria-label="Buka profil pribadi"
              aria-expanded={isProfileExpanded}
              aria-controls="personal-profile-panel"
              onClick={onProfileClick}
            >
              <span className="avatar avatar-profile">
                <ProfileAvatar
                  src={profileAvatarUrl}
                  initials={profileInitials}
                  onExpired={onAvatarImageError}
                />
              </span>
            </button>
          </div>
        </div>

        <div className="mobile-view-tabs" aria-label="Tampilan daftar">
          <button
            type="button"
            className={activeView === 'chats' ? 'selected' : ''}
            aria-current={activeView === 'chats' ? 'page' : undefined}
            onClick={() => onViewChange('chats')}
          >
            <ChatIcon name="message" size={15} /> Pesan
          </button>
          <button
            type="button"
            className={activeView === 'contacts' ? 'selected' : ''}
            aria-current={activeView === 'contacts' ? 'page' : undefined}
            onClick={() => onViewChange('contacts')}
          >
            <ChatIcon name="users" size={15} /> Kontak
            {outgoingRequestCount > 0 && (
              <span
                className="contact-request-badge mobile-contact-request-badge"
                aria-label={`${outgoingRequestCount} permintaan menunggu persetujuan`}
              >
                {outgoingRequestCount}
              </span>
            )}
          </button>
          <button
            type="button"
            className={activeView === 'archive' ? 'selected' : ''}
            aria-current={activeView === 'archive' ? 'page' : undefined}
            onClick={() => onViewChange('archive')}
          >
            <ChatIcon name="archive" size={15} /> Arsip
            {archivedChats.length > 0 && <span className="mobile-archive-count">{archivedChats.length}</span>}
          </button>
        </div>

        {isLoading ? (
          <p className="empty-state" role="status">Memuat percakapan...</p>
        ) : loadError ? (
          <div className="chat-load-error" role="alert">
            <p>{loadError}</p>
            <button type="button" onClick={onRetryLoad}>Coba lagi</button>
          </div>
        ) : activeView === 'contacts' ? (
          <ContactsList
            contacts={contacts}
            search={search}
            onSearchChange={onSearchChange}
            onSelectContact={onSelectContact}
            onAddContact={onAddContact}
            contactRequests={contactRequests}
            outgoingContactRequests={outgoingContactRequests}
            groupInvitations={groupInvitations}
            onRespondToContactRequest={onRespondToContactRequest}
            onRespondToGroupInvitation={onRespondToGroupInvitation}
            onRemoveContact={onRemoveContact}
          />
        ) : activeView === 'archive' ? (
          <>
            <label className="search-box">
              <ChatIcon name="search" size={18} />
              <input
                type="search"
                placeholder="Cari arsip..."
                value={search}
                onChange={(event) => onSearchChange(event.target.value)}
              />
            </label>
            <div className="list-heading">
              <span>Percakapan diarsipkan</span>
              <span className="filter-count">{archivedChats.length}</span>
            </div>
            <div className="conversation-list">
              {filteredChats.map((chat) => {
                const previewText = getChatPreview(chat)
                const isEncryptedNotice = previewText === 'Pesan terenkripsi'
                return (
                  <div className="archived-conversation-item" key={chat.id}>
                    <ChatAvatar chat={chat} />
                    <span className="conversation-copy">
                      <span className="conversation-topline"><strong>{chat.name}</strong></span>
                      <span className="conversation-bottomline">
                        <span>
                          {isEncryptedNotice && (
                            <ChatIcon
                              name="lock"
                              size={11}
                              className="lock-icon"
                              style={{ display: 'inline-block', verticalAlign: '-1px', marginRight: 4 }}
                            />
                          )}
                          {previewText}
                        </span>
                      </span>
                    </span>
                    <button
                      className="restore-chat-button"
                      type="button"
                      onClick={() => onRestoreChat(chat.id)}
                      aria-label={`Kembalikan percakapan ${chat.name}`}
                    >
                      Kembalikan
                    </button>
                  </div>
                )
              })}
              {filteredChats.length === 0 && (
                <p className="empty-state">{archivedChats.length ? 'Arsip tidak ditemukan.' : 'Belum ada percakapan yang diarsipkan.'}</p>
              )}
            </div>
          </>
        ) : (
          <>
            <label className="search-box">
              <ChatIcon name="search" size={18} />
              <input
                type="search"
                placeholder="Cari percakapan..."
                value={search}
                onChange={(event) => onSearchChange(event.target.value)}
              />
              <kbd>⌘ K</kbd>
            </label>

            <div className="list-heading">
              <span>Percakapan</span>
              <button className="text-button" type="button" onClick={onClearFilter}>Lihat semua</button>
            </div>
            <div className="filter-tabs" aria-label="Filter percakapan">
              {['Semua', 'Belum dibaca'].map((tab) => (
                <button
                  key={tab}
                  className={`filter-tab${filter === tab ? ' selected' : ''}`}
                  onClick={() => onFilterChange(tab)}
                >
                  {tab}
                  {tab === 'Belum dibaca' && <span className="filter-count">{unreadTotal}</span>}
                </button>
              ))}
            </div>

            <div className="conversation-list">
              {filteredChats.map((chat) => {
                const previewText = getChatPreview(chat)
                const isEncryptedNotice = previewText === 'Pesan terenkripsi'
                return (
                  <button
                    key={chat.id}
                    className={`conversation-item${activeId === chat.id ? ' selected' : ''}`}
                    onClick={() => onSelectChat(chat.id)}
                  >
                    <ChatAvatar chat={chat} />
                    <span className="conversation-copy">
                      <span className="conversation-topline">
                        <strong>{chat.name}</strong>
                        <time>{getChatTime(chat)}</time>
                      </span>
                      <span className="conversation-bottomline">
                        <span>
                          {isEncryptedNotice && (
                            <ChatIcon
                              name="lock"
                              size={11}
                              className="lock-icon"
                              style={{ display: 'inline-block', verticalAlign: '-1px', marginRight: 4 }}
                            />
                          )}
                          {previewText}
                        </span>
                        {chat.unread > 0 && <span className="unread-count">{chat.unread}</span>}
                      </span>
                    </span>
                  </button>
                )
              })}
              {filteredChats.length === 0 && (
                <p className="empty-state">Tidak ada percakapan yang cocok.</p>
              )}
            </div>

          </>
        )}
        <button
          className="new-chat-button floating-new-chat-button"
          type="button"
          aria-label="Buat grup baru"
          onClick={onNewChat}
          disabled={isLoading}
        >
          <ChatIcon name="plus" size={22} />
        </button>
      </aside>
    </>
  )
}

export default ChatSidebar
