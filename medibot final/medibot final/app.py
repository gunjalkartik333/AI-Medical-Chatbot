from flask import Flask, render_template, request, jsonify, Response, stream_with_context
from flask_sqlalchemy import SQLAlchemy
from datetime import datetime
import openai
import os
import json
from dotenv import load_dotenv

load_dotenv()

app = Flask(__name__)

# Database config
app.config['SQLALCHEMY_DATABASE_URI'] = os.getenv('DATABASE_URL', 'sqlite:///medibot.db')
app.config['SQLALCHEMY_TRACK_MODIFICATIONS'] = False
db = SQLAlchemy(app)

# Groq client (free alternative to OpenAI — same API format)
client = openai.OpenAI(
    api_key=os.getenv('GROQ_API_KEY'),
    base_url='https://api.groq.com/openai/v1'
)

MEDICAL_SYSTEM_PROMPT = """You are MediBot, an AI medical assistant. When a user describes symptoms or asks about a disease:

1. Acknowledge their concern empathetically
2. Provide a **Possible Condition** section with likely conditions based on symptoms
3. Provide a **Recommended Medicines** section with commonly used medications (include dosage notes if applicable)
4. Provide a **Precautions** section with important safety measures and lifestyle advice
5. Always include a **Disclaimer** reminding the user to consult a licensed healthcare professional before taking any medication

Format your response clearly with headers and bullet points. Be informative yet compassionate."""


# ── Database Models ──────────────────────────────────────────────────────────

class Conversation(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    title = db.Column(db.String(200), nullable=False)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    messages = db.relationship('Message', backref='conversation', lazy=True, cascade='all, delete-orphan')

    def to_dict(self):
        return {'id': self.id, 'title': self.title, 'createdAt': self.created_at.isoformat()}


class Message(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    conversation_id = db.Column(db.Integer, db.ForeignKey('conversation.id'), nullable=False)
    role = db.Column(db.String(20), nullable=False)
    content = db.Column(db.Text, nullable=False)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

    def to_dict(self):
        return {
            'id': self.id,
            'conversationId': self.conversation_id,
            'role': self.role,
            'content': self.content,
            'createdAt': self.created_at.isoformat()
        }


# ── Routes ───────────────────────────────────────────────────────────────────

@app.route('/')
def index():
    return render_template('index.html')


@app.route('/api/conversations', methods=['GET'])
def list_conversations():
    convs = Conversation.query.order_by(Conversation.created_at.asc()).all()
    return jsonify([c.to_dict() for c in convs])


@app.route('/api/conversations', methods=['POST'])
def create_conversation():
    data = request.get_json()
    title = data.get('title', 'New Conversation')
    conv = Conversation(title=title)
    db.session.add(conv)
    db.session.commit()
    return jsonify(conv.to_dict()), 201


@app.route('/api/conversations/<int:conv_id>', methods=['GET'])
def get_conversation(conv_id):
    conv = Conversation.query.get_or_404(conv_id)
    result = conv.to_dict()
    result['messages'] = [m.to_dict() for m in conv.messages]
    return jsonify(result)


@app.route('/api/conversations/<int:conv_id>', methods=['PUT'])
def update_conversation(conv_id):
    conv = Conversation.query.get_or_404(conv_id)
    data = request.get_json()
    if 'title' in data and data['title'].strip():
        conv.title = data['title'].strip()
        db.session.commit()
    return jsonify(conv.to_dict())


@app.route('/api/conversations/<int:conv_id>', methods=['DELETE'])
def delete_conversation(conv_id):
    conv = Conversation.query.get_or_404(conv_id)
    db.session.delete(conv)
    db.session.commit()
    return '', 204


@app.route('/api/conversations/<int:conv_id>/messages', methods=['POST'])
def send_message(conv_id):
    conv = Conversation.query.get_or_404(conv_id)
    data = request.get_json()
    user_content = data.get('content', '')

    # Save user message
    user_msg = Message(conversation_id=conv_id, role='user', content=user_content)
    db.session.add(user_msg)
    db.session.commit()

    # Build message history (exclude empty placeholder messages)
    history = Message.query.filter_by(conversation_id=conv_id).order_by(Message.created_at).all()
    chat_messages = [{'role': 'system', 'content': MEDICAL_SYSTEM_PROMPT}]
    chat_messages += [{'role': m.role, 'content': m.content} for m in history if m.content.strip()]

    def generate():
        full_response = ''
        # Save an empty assistant message first to lock in the DB row
        assistant_msg = Message(conversation_id=conv_id, role='assistant', content='')
        db.session.add(assistant_msg)
        db.session.commit()

        try:
            stream = client.chat.completions.create(
                model='llama-3.1-8b-instant',
                messages=chat_messages,
                stream=True,
                max_tokens=2048,
            )
            for chunk in stream:
                content = chunk.choices[0].delta.content
                if content:
                    full_response += content
                    yield f"data: {json.dumps({'content': content})}\n\n"

            yield f"data: {json.dumps({'done': True})}\n\n"
        except Exception as e:
            full_response += f"\n\n[Error: {str(e)}]"
            yield f"data: {json.dumps({'error': str(e)})}\n\n"
        finally:
            # Update and commit whatever we managed to capture
            assistant_msg.content = full_response
            db.session.commit()

    return Response(stream_with_context(generate()), mimetype='text/event-stream',
                    headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'})


# ── Startup ──────────────────────────────────────────────────────────────────

if __name__ == '__main__':
    with app.app_context():
        db.create_all()
    print("\n✅ MediBot is running!")
    print("   Open http://localhost:3000 in your browser\n")
    app.run(debug=True, port=3000)
