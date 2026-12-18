// Privacidad del perfil PCN: una sola forma para serializar y para
// validar, compartida por las rutas de auth (GET del perfil) y sociales
// (PATCH). Una columna ausente o distinta de 0 significa permitido.
export function profilePrivacyOf(row) {
    return {
        showBio: !row || row.show_bio !== 0,
        showFollowers: !row || row.show_followers !== 0,
        allowComments: !row || row.allow_comments !== 0,
        allowGroupInvites: !row || row.allow_group_invites !== 0,
        allowTestingInvites: !row || row.allow_testing_invites !== 0
    };
}

export const PROFILE_PRIVACY_COLUMNS = {
    showBio: 'show_bio',
    showFollowers: 'show_followers',
    allowComments: 'allow_comments',
    allowGroupInvites: 'allow_group_invites',
    allowTestingInvites: 'allow_testing_invites'
};
