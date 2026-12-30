export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "17.1"
  }
  public: {
    Tables: {
      bot_invite_answers: {
        Row: {
          answer: string
          answered_at: string
          chat_id: number
          invite_id: number
        }
        ComputedFields: never
        Insert: {
          answer: string
          answered_at?: string
          chat_id: number
          invite_id: number
        }
        Update: {
          answer?: string
          answered_at?: string
          chat_id?: number
          invite_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "bot_invite_answers_invite_id_fkey"
            columns: ["invite_id"]
            isOneToOne: false
            referencedRelation: "bot_invites"
            referencedColumns: ["id"]
          },
        ]
      }
      bot_invites: {
        Row: {
          bot_username: string
          created_at: string
          created_by: number
          id: number
          start_param: string | null
        }
        ComputedFields: never
        Insert: {
          bot_username: string
          created_at?: string
          created_by: number
          id?: never
          start_param?: string | null
        }
        Update: {
          bot_username?: string
          created_at?: string
          created_by?: number
          id?: never
          start_param?: string | null
        }
        Relationships: []
      }
      bot_settings: {
        Row: {
          id: number
          message_text: string
          owner_chat_id: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          id?: number
          message_text?: string
          owner_chat_id?: number | null
          updated_at?: string
        }
        Update: {
          id?: number
          message_text?: string
          owner_chat_id?: number | null
          updated_at?: string
        }
        Relationships: []
      }
      bot_users: {
        Row: {
          ai_enabled: boolean
          auto_send: boolean
          chat_id: number
          created_at: string
          logged_in: boolean
          login_token: string | null
          login_token_expires_at: string | null
          message_text: string
          pending_action: string | null
          phone: string | null
          phone_code_hash: string | null
          session: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          ai_enabled?: boolean
          auto_send?: boolean
          chat_id: number
          created_at?: string
          logged_in?: boolean
          login_token?: string | null
          login_token_expires_at?: string | null
          message_text?: string
          pending_action?: string | null
          phone?: string | null
          phone_code_hash?: string | null
          session?: string | null
          updated_at?: string
        }
        Update: {
          ai_enabled?: boolean
          auto_send?: boolean
          chat_id?: number
          created_at?: string
          logged_in?: boolean
          login_token?: string | null
          login_token_expires_at?: string | null
          message_text?: string
          pending_action?: string | null
          phone?: string | null
          phone_code_hash?: string | null
          session?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      tg_account: {
        Row: {
          auto_send: boolean
          id: number
          logged_in: boolean
          login_token: string | null
          login_token_expires_at: string | null
          phone: string | null
          phone_code_hash: string | null
          session: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          auto_send?: boolean
          id?: number
          logged_in?: boolean
          login_token?: string | null
          login_token_expires_at?: string | null
          phone?: string | null
          phone_code_hash?: string | null
          session?: string | null
          updated_at?: string
        }
        Update: {
          auto_send?: boolean
          id?: number
          logged_in?: boolean
          login_token?: string | null
          login_token_expires_at?: string | null
          phone?: string | null
          phone_code_hash?: string | null
          session?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      user_channels: {
        Row: {
          chat_id: number
          created_at: string
          fixed_target: string | null
          keyword: string | null
          last_post_id: number
          username: string
        }
        ComputedFields: never
        Insert: {
          chat_id: number
          created_at?: string
          fixed_target?: string | null
          keyword?: string | null
          last_post_id?: number
          username: string
        }
        Update: {
          chat_id?: number
          created_at?: string
          fixed_target?: string | null
          keyword?: string | null
          last_post_id?: number
          username?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_channels_chat_id_fkey"
            columns: ["chat_id"]
            isOneToOne: false
            referencedRelation: "bot_users"
            referencedColumns: ["chat_id"]
          },
        ]
      }
      watched_channels: {
        Row: {
          created_at: string
          fixed_target: string | null
          keyword: string | null
          last_post_id: number
          username: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          fixed_target?: string | null
          keyword?: string | null
          last_post_id?: number
          username: string
        }
        Update: {
          created_at?: string
          fixed_target?: string | null
          keyword?: string | null
          last_post_id?: number
          username?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      [_ in never]: never
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
